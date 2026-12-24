import type { DiffLine, FeedItem } from "../shared/types.ts";

type Input = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** At most this much of a tool's output goes to the page. */
const OUTPUT = 4_000;
const clip = (s: string) => (s.length > OUTPUT ? `${s.slice(0, OUTPUT)}\n(${s.length - OUTPUT} more characters)` : s);

const short = (path: string, root: string) => (root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path);

/** A tool call in the words of the page: what it does, and to what. */
export function describeTool(tool: string, input: Input, root: string): { name: string; target: string } {
  const file = short(str(input.file_path ?? input.notebook_path ?? input.path), root);
  switch (tool) {
    case "Bash":
    case "PowerShell":
      return { name: "Run", target: str(input.command) };
    case "Read":
      return { name: "Read", target: file };
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return { name: "Edit", target: file };
    case "Write":
      return { name: "Write", target: file };
    case "Glob":
    case "Grep":
      return { name: "Search", target: str(input.pattern) };
    case "WebFetch":
      return { name: "Open", target: str(input.url) };
    case "WebSearch":
      return { name: "Search", target: str(input.query) };
    case "Agent":
    case "Task":
      return { name: "Agent", target: str(input.description) };
    case "Skill":
      return { name: "Skill", target: str(input.skill ?? input.command) };
    case "mcp__ofr__deliver":
      return { name: "Deliver", target: str(input.title) };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) return { name: words(mcp[2] ?? ""), target: words(mcp[1] ?? "") };
  return { name: words(tool), target: str(input.description ?? input.subject) };
}
const words = (s: string) => {
  const w = s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** The lines an edit takes out and puts in. The same lines at both ends are left out. */
export function editLines(tool: string, input: Input): DiffLine[] | undefined {
  if (tool === "Write") return changed("", str(input.content));
  if (tool === "Edit") return changed(str(input.old_string), str(input.new_string));
  if (tool === "MultiEdit" && Array.isArray(input.edits))
    return input.edits.flatMap((e: Input) => changed(str(e.old_string), str(e.new_string)));
  return undefined;
}
function changed(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.replace(/\n$/, "").split("\n");
  while (a.length && b.length && a[0] === b[0]) a.shift(), b.shift();
  while (a.length && b.length && a.at(-1) === b.at(-1)) a.pop(), b.pop();
  return [...a.map((text) => ({ sign: "-" as const, text })), ...b.map((text) => ({ sign: "+" as const, text }))];
}

/** The text of a tool's result. Pictures and the like are only named. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: Input) => (b.type === "text" ? str(b.text) : `(${str(b.type)})`)).join("\n");
}

/** What this app asks about itself, so the call needs no line of its own. */
const QUIET = new Set(["AskUserQuestion", "ExitPlanMode", "EnterPlanMode", "TodoWrite", "ToolSearch"]);

type Said = {
  type: string;
  uuid?: string;
  parent_tool_use_id?: string | null;
  message?: unknown;
  event?: unknown;
  isMeta?: boolean;
  isSynthetic?: boolean;
};

/** Turns Claude Code's messages, live or from its files, into what a thread shows. */
export class Feed {
  readonly items: FeedItem[] = [];
  readonly #root: string;
  /** The text that is being written now. */
  #writing: Extract<FeedItem, { kind: "text" }> | null = null;
  readonly #plans = new Set<string>();
  #count = 0;

  constructor(root: string) {
    this.#root = root;
  }

  /** Put an item of the app's own in. */
  put(item: FeedItem): FeedItem {
    this.items.push(item);
    return item;
  }

  id(): string {
    return `i${++this.#count}`;
  }

  /** Take in one message. Returns the items that are new or changed. */
  take(said: Said): FeedItem[] {
    // A subagent's own steps stay inside its one line.
    if (said.parent_tool_use_id) return [];
    if (said.type === "stream_event") return this.#delta(said.event as Input);
    const content = (said.message as Input | undefined)?.content;
    if (said.type === "assistant" && Array.isArray(content)) return content.flatMap((b: Input) => this.#block(b));
    if (said.type === "user") {
      const blocks: Input[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
      return blocks.flatMap((b) =>
        b.type === "tool_result" ? this.#result(b) : b.type === "text" && !said.isMeta && !said.isSynthetic ? this.#mine(str(b.text)) : [],
      );
    }
    return [];
  }

  /** The turn is over: nothing is being written or run any more. */
  settle(): FeedItem[] {
    this.#writing = null;
    return this.items.filter((i) => i.kind === "tool" && i.state === "working" && ((i.state = "failed"), true));
  }

  #delta(event: Input | undefined): FeedItem[] {
    const block = event?.content_block as Input | undefined;
    if (event?.type === "content_block_start" && block?.type === "text") {
      this.#writing = { id: this.id(), kind: "text", text: "" };
      return [];
    }
    const text = str((event?.delta as Input | undefined)?.text);
    const now = this.#writing;
    if (event?.type !== "content_block_delta" || !text || !now) return [];
    if (!now.text) this.items.push(now);
    now.text += text;
    return [now];
  }

  #block(block: Input): FeedItem[] {
    if (block.type === "text") {
      const text = str(block.text);
      const now = this.#writing;
      this.#writing = null;
      if (!text.trim()) return [];
      if (now?.text) {
        now.text = text;
        return [now];
      }
      return [this.put({ id: this.id(), kind: "text", text })];
    }
    if (block.name === "ExitPlanMode") this.#plans.add(str(block.id));
    if (block.type !== "tool_use" || QUIET.has(str(block.name))) return [];
    const [tool, input] = [str(block.name), (block.input ?? {}) as Input];
    // The plan's own file. The plan is shown when it is ready.
    if (/\/plans\/[\w-]+\.md$/.test(str(input.file_path)) && !str(input.file_path).startsWith(`${this.#root}/`)) return [];
    const diff = editLines(tool, input);
    return [
      this.put({
        id: str(block.id),
        kind: "tool",
        ...describeTool(tool, input, this.#root),
        ...(diff?.length && { diff }),
        state: "working",
      }),
    ];
  }

  #result(block: Input): FeedItem[] {
    const plan = /\n## Approved Plan[^\n]*:\n([\s\S]+)$/.exec(resultText(block.content))?.[1];
    if (plan && this.#plans.delete(str(block.tool_use_id)))
      return [this.put({ id: this.id(), kind: "text", text: plan }), this.put({ id: this.id(), kind: "note", text: "Plan approved" })];
    const item = this.items.findLast((i) => i.id === block.tool_use_id);
    if (item?.kind !== "tool") return [];
    item.state = block.is_error ? "failed" : "done";
    const output = clip(resultText(block.content).trim());
    // What Read and Edit say back only repeats the file.
    if (output && (item.state === "failed" || !["Read", "Edit", "Write"].includes(item.name))) item.output = output;
    return [item];
  }

  #mine(text: string): FeedItem[] {
    const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();
    const command = tag("command-name");
    if (command) return [this.put({ id: this.id(), kind: "me", text: `${command} ${tag("command-args") ?? ""}`.trim() })];
    const printed = tag("local-command-stdout") ?? tag("local-command-stderr");
    if (printed !== undefined) return printed ? [this.put({ id: this.id(), kind: "note", text: printed })] : [];
    if (/^\[Request interrupted by user/.test(text)) return [this.put({ id: this.id(), kind: "note", text: "Stopped" })];
    if (!text.trim() || /^<(system-reminder|local-command-caveat|task-notification)>/.test(text)) return [];
    return [this.put({ id: this.id(), kind: "me", text })];
  }
}
