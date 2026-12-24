import { randomUUID } from "node:crypto";
import {
  type CanUseTool,
  getSessionMessages,
  type Options,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { FeedItem, Mode, Model, Thread, ThreadAnswer, ThreadAsk, ThreadDetail, ThreadState } from "../shared/types.ts";
import { claudeEnv, findClaude } from "./claude.ts";
import { Problem } from "./errors.ts";
import { describeTool, Feed } from "./feed.ts";
import { isFolder } from "./git.ts";
import type { Hub } from "./hub.ts";
import type { Store } from "./store.ts";

type Waiting = { ask: ThreadAsk;
  /** Its words are all there is to know, as with a command. */
  command: boolean; input: Record<string, unknown>; suggestions: PermissionUpdate[]; reply: (r: PermissionResult) => void };

/** A thread that has been opened since the app started. */
type Open = {
  feed: Feed;
  waiting: Map<string, Waiting>;
  session?: { query: Query; say: (text: string) => void; end: () => void; mode: Mode; model: string };
  stopping: boolean;
  idle?: NodeJS.Timeout;
};

/** The conversation about a draft works in the draft's folder, and knows how factories are written. */
export type DraftPlace = (draft: string) => { folder: string; options: Partial<Options> };

export type ThreadOptions = { claude?: () => string | null; env?: () => Record<string, string | undefined>; idleMs?: number; draft?: DraftPlace };

/** Runs one Claude Code session for each thread, and closes it when nobody has used it for a while. */
export class Threads {
  readonly #store: Store;
  readonly #hub: Hub;
  readonly #changed: () => void;
  readonly #options: Required<ThreadOptions>;
  readonly #open = new Map<string, Promise<Open>>();
  readonly #news = new Map<string, { thread: string; item: FeedItem }>();
  #telling?: NodeJS.Timeout;
  #models?: Promise<Model[]>;

  constructor(store: Store, hub: Hub, changed: () => void, options: ThreadOptions = {}) {
    this.#store = store;
    this.#hub = hub;
    this.#changed = changed;
    this.#options = { claude: findClaude, env: claudeEnv, idleMs: 10 * 60_000, draft: noDrafts, ...options };
    // Whatever was going on ended with the last app process.
    if (store.data.threads.some((t) => t.state === "working" || t.state === "asks"))
      store.update((d) => {
        for (const t of d.threads) if (t.state === "working" || t.state === "asks") Object.assign(t, { state: "stopped", waits: undefined, ask: undefined });
      });
  }

  /** `about` is a project's id, or a draft. */
  async start(about: string | { draft: string }, text: string, mode: Mode, model: string): Promise<Thread> {
    const thread: Thread = {
      id: randomUUID(),
      ...(typeof about === "string" ? { project: about } : { project: "", draft: about.draft }),
      title: titleOf(text),
      mode,
      model,
      state: "done",
      updatedAt: new Date().toISOString(),
    };
    this.#folder(thread);
    this.#claude();
    this.#store.update((d) => d.threads.unshift(thread));
    this.#open.set(thread.id, Promise.resolve({ feed: new Feed(this.#folder(thread)), waiting: new Map(), stopping: false }));
    await this.send(thread.id, text);
    return this.#thread(thread.id);
  }

  async detail(id: string): Promise<ThreadDetail> {
    const thread = this.#thread(id);
    const open = await this.#opened(id);
    return { thread, feed: open.feed.items, asks: [...open.waiting.values()].map((w) => w.ask) };
  }

  async send(id: string, text: string): Promise<void> {
    if (!text.trim()) throw new Problem("Write a message first.");
    const thread = this.#thread(id);
    const folder = this.#folder(thread);
    const claude = this.#claude();
    const open = await this.#opened(id);
    if (open.waiting.size) throw new Problem("Answer the question first, or press Stop.", 409);
    clearTimeout(open.idle);
    // Settings that changed since the session started.
    const s = open.session;
    if (s && s.mode !== thread.mode) await s.query.setPermissionMode(thread.mode).then(() => (s.mode = thread.mode));
    if (s && s.model !== thread.model) await s.query.setModel(thread.model || undefined).then(() => (s.model = thread.model));
    this.#show(id, open.feed.put({ id: open.feed.id(), kind: "me", text }));
    this.#set(id, "working");
    open.stopping = false;
    open.session ??= this.#begin(thread, folder, claude, open);
    open.session.say(text);
  }

  async change(id: string, change: { title?: string; mode?: Mode; model?: string }): Promise<Thread> {
    this.#thread(id);
    const title = change.title?.trim();
    this.#store.update((d) => {
      const t = d.threads.find((x) => x.id === id);
      if (t) Object.assign(t, title && { title }, change.mode && { mode: change.mode }, change.model !== undefined && { model: change.model });
    });
    this.#changed();
    const session = (await this.#open.get(id))?.session;
    // Mid-turn, the mode applies to the next step.
    if (session && change.mode) {
      await session.query.setPermissionMode(change.mode);
      session.mode = change.mode;
    }
    return this.#thread(id);
  }

  async answer(id: string, ask: string, answer: ThreadAnswer): Promise<void> {
    const open = await this.#opened(id);
    const w = open.waiting.get(ask);
    if (!w) throw new Problem("Already answered.", 409);
    open.waiting.delete(ask);
    if (w.ask.kind === "questions" && answer.allow) {
      w.reply({ behavior: "allow", updatedInput: { ...w.input, answers: answer.answers ?? {} } });
      const said = Object.values(answer.answers ?? {}).join("\n");
      if (said) this.#show(id, open.feed.put({ id: open.feed.id(), kind: "me", text: said }));
    } else if (answer.allow) {
      if (w.ask.kind === "plan") await this.#leavePlan(id, open);
      w.reply({ behavior: "allow", updatedInput: w.input, ...(answer.always && { updatedPermissions: w.suggestions }) });
    } else {
      const message = answer.message?.trim();
      if (message) this.#show(id, open.feed.put({ id: open.feed.id(), kind: "me", text: message }));
      w.reply({ behavior: "deny", message: message || "The user said no to this. Ask what they want instead." });
    }
    this.#asks(id, open);
    this.#wait(id, open);
  }

  async stop(id: string): Promise<void> {
    this.#thread(id);
    const open = await this.#opened(id);
    if (!open.session) return;
    open.stopping = true;
    for (const w of open.waiting.values()) w.reply({ behavior: "deny", message: "The user pressed Stop.", interrupt: true });
    open.waiting.clear();
    this.#asks(id, open);
    await open.session.query.interrupt().catch(() => {});
  }

  /** Take a thread off the list. Its conversation stays in Claude Code's files. */
  async remove(id: string): Promise<void> {
    this.#thread(id);
    (await this.#open.get(id))?.session?.end();
    this.#open.delete(id);
    this.#store.update((d) => void (d.threads = d.threads.filter((t) => t.id !== id)));
    this.#changed();
  }

  /** The models Claude Code offers with this sign-in. Asking costs nothing: no message is sent. */
  models(): Promise<Model[]> {
    this.#models ??= this.#askModels().catch(() => {
      this.#models = undefined;
      return [];
    });
    return this.#models;
  }

  async #askModels(): Promise<Model[]> {
    const q = query({
      prompt: (async function* () {
        await new Promise(() => {});
      })(),
      options: { pathToClaudeCodeExecutable: this.#claude(), env: this.#options.env(), settingSources: [], persistSession: false },
    });
    try {
      const models = await Promise.race([
        q.supportedModels(),
        new Promise<never>((_, no) => setTimeout(() => no(new Error("no answer")), 15_000).unref()),
      ]);
      return models.map((m) => ({ value: m.value, name: m.displayName, about: m.description }));
    } finally {
      q.close();
    }
  }

  async close(): Promise<void> {
    clearTimeout(this.#telling);
    for (const open of await Promise.all(this.#open.values())) {
      clearTimeout(open.idle);
      open.session?.end();
    }
  }

  // ---

  #thread(id: string): Thread {
    const thread = this.#store.data.threads.find((t) => t.id === id);
    if (!thread) throw new Problem("This thread does not exist.", 404);
    return thread;
  }

  #folder(thread: Thread): string {
    if (thread.draft) return this.#options.draft(thread.draft).folder;
    const project = this.#store.data.projects.find((p) => p.id === thread.project);
    if (!project) throw new Problem("This thread's project does not exist.", 404);
    if (!isFolder(project.folder)) throw new Problem(`The project's folder, ${project.folder}, is no longer there.`, 409);
    return project.folder;
  }

  #claude(): string {
    const claude = this.#options.claude();
    if (!claude) throw new Problem("Claude Code is not installed on this computer.", 409);
    return claude;
  }

  #opened(id: string): Promise<Open> {
    let open = this.#open.get(id);
    if (!open) {
      open = this.#read(id);
      this.#open.set(id, open);
      open.catch(() => this.#open.delete(id));
    }
    return open;
  }

  /** The conversation so far, from Claude Code's own files. */
  async #read(id: string): Promise<Open> {
    const thread = this.#thread(id);
    const root = thread.draft ? this.#folder(thread) : (this.#store.data.projects.find((p) => p.id === thread.project)?.folder ?? "");
    const feed = new Feed(root);
    for (const message of await getSessionMessages(id)) feed.take(message);
    feed.settle();
    return { feed, waiting: new Map(), stopping: false };
  }

  #begin(thread: Thread, folder: string, claude: string, open: Open): NonNullable<Open["session"]> {
    const queue: SDKUserMessage[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    async function* prompts() {
      while (!ended) {
        const next = queue.shift();
        if (next) yield next;
        else await new Promise<void>((r) => (wake = r));
      }
    }
    const known = open.feed.items.some((i) => i.kind !== "me") || open.feed.items.length > 1;
    let trouble = "";
    const q = query({
      prompt: prompts(),
      options: {
        cwd: folder,
        pathToClaudeCodeExecutable: claude,
        env: this.#options.env(),
        ...(known ? { resume: thread.id } : { sessionId: thread.id }),
        // Without a mode, Claude Code would take its own default, which may not ask.
        permissionMode: thread.mode,
        ...(thread.model && { model: thread.model }),
        // A plain Claude Code session: its own prompt, and the user's settings and skills.
        systemPrompt: { type: "preset", preset: "claude_code" },
        settingSources: ["user", "project", "local"],
        includePartialMessages: true,
        ...(thread.draft && this.#options.draft(thread.draft).options),
        canUseTool: this.#asker(thread.id, folder, open),
        stderr: (text) => (trouble = (trouble + text).slice(-2_000)),
      },
    });
    void this.#listen(thread.id, q, open, () => trouble);
    return {
      query: q,
      mode: thread.mode,
      model: thread.model,
      say(text) {
        queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null });
        wake?.();
      },
      end() {
        ended = true;
        wake?.();
        q.close();
      },
    };
  }

  async #listen(id: string, q: Query, open: Open, trouble: () => string): Promise<void> {
    let why = "";
    try {
      for await (const message of q) this.#heard(id, message, open);
    } catch (error) {
      why = (error as Error).message;
    }
    if (open.session?.query !== q) return;
    open.session = undefined;
    clearTimeout(open.idle);
    open.waiting.clear();
    // Closed while it had nothing to do: the next message opens it again.
    const thread = this.#store.data.threads.find((t) => t.id === id);
    if (!thread || (thread.state !== "working" && thread.state !== "asks")) return;
    this.#asks(id, open);
    for (const item of open.feed.settle()) this.#show(id, item);
    if (!open.stopping) {
      const text = `Claude Code ended unexpectedly. ${trouble().trim().split("\n").at(-1) || why}`.trim();
      this.#show(id, open.feed.put({ id: open.feed.id(), kind: "error", text }));
    }
    this.#set(id, open.stopping ? "stopped" : "failed");
  }

  #heard(id: string, message: SDKMessage, open: Open): void {
    if (message.type === "result") {
      for (const item of open.feed.settle()) this.#show(id, item);
      const failed = message.is_error && !open.stopping;
      if (open.stopping) this.#show(id, open.feed.put({ id: open.feed.id(), kind: "note", text: "Stopped" }));
      if (failed) {
        const text = message.subtype === "success" ? message.result : message.errors.join("\n") || "Claude Code could not finish this turn.";
        // An API error has already been said as text.
        const last = open.feed.items.at(-1);
        if (!(last?.kind === "text" && last.text === text)) this.#show(id, open.feed.put({ id: open.feed.id(), kind: "error", text }));
      }
      this.#set(id, open.stopping ? "stopped" : failed ? "failed" : "done");
      open.stopping = false;
      open.idle = setTimeout(() => open.session?.end(), this.#options.idleMs);
      open.idle.unref();
      return;
    }
    if (message.type === "assistant" || message.type === "user" || message.type === "stream_event") {
      // The user's own words are on the page since they were sent.
      if (message.type === "user" && !hasResult(message.message.content) && !("isReplay" in message && message.isReplay && isPrinted(message.message.content))) return;
      // A turn that Claude Code starts by itself, such as when a background task ends.
      if (message.type === "assistant" && this.#thread(id).state === "done") {
        clearTimeout(open.idle);
        this.#set(id, "working");
      }
      for (const item of open.feed.take(message)) this.#show(id, item);
    }
  }

  #asker(id: string, folder: string, open: Open): CanUseTool {
    return (tool, input, options) =>
      new Promise((reply) => {
        const ask = this.#toAsk(tool, input, folder, options);
        const waiting: Waiting = { ask, command: tool === "Bash", input, suggestions: options.suggestions ?? [], reply };
        open.waiting.set(ask.id, waiting);
        options.signal.addEventListener("abort", () => {
          if (!open.waiting.delete(ask.id)) return;
          reply({ behavior: "deny", message: "No longer needed." });
          this.#asks(id, open);
        });
        this.#asks(id, open);
        this.#wait(id, open);
      });
  }

  #toAsk(tool: string, input: Record<string, unknown>, folder: string, options: Parameters<CanUseTool>[2]): ThreadAsk {
    const id = options.toolUseID;
    if (tool === "ExitPlanMode") return { id, kind: "plan", plan: String(input.plan ?? "") };
    if (tool === "AskUserQuestion" && Array.isArray(input.questions)) {
      const questions = input.questions.map((q) => ({ question: String(q.question), options: q.options ?? [], many: !!q.multiSelect }));
      return { id, kind: "questions", questions };
    }
    const { name, target } = describeTool(tool, input, folder);
    const always = !!options.suggestions?.length && !options.suppressAlwaysAllowRule;
    return { id, kind: "tool", title: `${name} ${target}`.trim(), detail: options.decisionReason ?? options.description ?? "", always };
  }

  /** An approved plan is carried out with the usual questions. */
  async #leavePlan(id: string, open: Open): Promise<void> {
    this.#store.update((d) => {
      const t = d.threads.find((x) => x.id === id);
      if (t) t.mode = "default";
    });
    if (open.session) {
      open.session.mode = "default";
      await open.session.query.setPermissionMode("default").catch(() => {});
    }
  }

  /** Text grows many times a second, so items go out in small batches. */
  #show(thread: string, item: FeedItem): void {
    this.#news.set(`${thread} ${item.id}`, { thread, item });
    this.#telling ??= setTimeout(() => {
      this.#telling = undefined;
      const news = [...this.#news.values()];
      this.#news.clear();
      for (const n of news) this.#hub.send({ type: "item", ...n });
    }, 50);
  }

  #asks(thread: string, open: Open): void {
    this.#hub.send({ type: "asks", thread, asks: [...open.waiting.values()].map((w) => w.ask) });
  }

  /** Shows the first question that is still open, or that work goes on. */
  #wait(id: string, open: Open): void {
    const [first] = open.waiting.values();
    if (!first) return this.#set(id, "working");
    const { ask, command } = first;
    const waits = ask.kind === "tool" ? ask.title : ask.kind === "plan" ? "The plan is ready to approve" : ask.questions[0]?.question;
    this.#set(id, "asks", waits, { id: ask.id, kind: command ? "command" : "other" });
  }

  #set(id: string, state: ThreadState, waits?: string, ask?: Thread["ask"]): void {
    this.#store.update((d) => {
      const t = d.threads.find((x) => x.id === id);
      if (t) Object.assign(t, { state, waits, ask, updatedAt: new Date().toISOString() });
    });
    this.#changed();
  }
}

const noDrafts: DraftPlace = () => {
  throw new Problem("This draft does not exist any more.", 404);
};
const hasResult = (content: unknown) => Array.isArray(content) && content.some((b) => b.type === "tool_result");
const isPrinted = (content: unknown) => typeof content === "string" && content.includes("<local-command-std");

function titleOf(text: string): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}...` : line;
}
