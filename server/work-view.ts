/** Turns what ofrd says about a task into a workstream of the app. No calls, so it is easy to test. */
import type { Delivered, FeedItem, StageState, WorkAsk, WorkItem, WorkRun, Workstream, WorkState } from "../shared/types.ts";
import { Feed } from "./feed.ts";
import type { Activity, Config, Question, Run, Stage, Task } from "./ofr.ts";

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const words = (name: string) => name.replaceAll("-", " ").replaceAll("_", " ");

export function toWorkstream(task: Task, project: string | null): Workstream {
  const open = (task.questions ?? []).filter((q) => q.answer === undefined);
  const state = stateOf(task, open);
  const t = task.trigger;
  return {
    id: task.id,
    project,
    factory: task.factory,
    title: titleOf(task.prompt),
    prompt: task.prompt,
    state,
    about: aboutOf(task, state),
    ...(state === "working" && queued(task)),
    spentUsd: task.costUsd ?? task.runs.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
    ...(task.limitUsd !== undefined && { limitUsd: task.limitUsd }),
    createdAt: task.createdAt,
    ...(task.finishedAt && { finishedAt: task.finishedAt }),
    updatedAt: task.finishedAt ?? open.at(-1)?.openedAt ?? task.createdAt,
    asks: open.filter((q) => q.kind !== "reply").map(toAsk),
    source: !t ? "You" : t.schedule ? "Schedule" : t.provider === "github" ? "GitHub" : t.provider === "slack" ? "Slack" : t.provider === "linear" ? "Linear" : "Automation",
    ...(t && { startedBy: `${t.schedule ? "the schedule" : { github: "GitHub, for", slack: "Slack, for", linear: "Linear, for" }[t.provider ?? ""] ?? "the automation"} ${t.automation}`, automation: t.automation }),
  };
}

/** ofrd lets only some runs work at once. The others say why they wait. */
function queued(task: Task): { queued: string } | undefined {
  const last = task.runs.findLast((r) => !r.finishedAt && !r.scorer);
  return last?.state === "QUEUED" && last.reason ? { queued: last.reason } : undefined;
}

const cutOff = (task: Task) => task.runs.find((r) => r.state === "ERROR" && r.reason?.startsWith("interrupted"));

function stateOf(task: Task, open: Question[]): WorkState {
  const kinds = new Set(open.map((q) => q.kind));
  if (kinds.has("retry")) return "interrupted";
  if (task.state === "SUCCEEDED") return "done";
  if (task.state === "CANCELLED") return "stopped";
  if (task.state === "FAILED" || task.state === "ERROR") return cutOff(task) ? "interrupted" : "failed";
  if (kinds.has("gate") || kinds.has("decision") || kinds.has("limit")) return "asks";
  return kinds.has("reply") ? "done" : "working";
}

function aboutOf(task: Task, state: WorkState): string {
  if (state === "interrupted" || state === "failed") {
    const asked = task.questions?.find((q) => q.kind === "retry" && q.answer === undefined);
    if (asked) return asked.prompt;
    const bad = cutOff(task) ?? task.runs.find((r) => r.state === "FAILED" || r.state === "ERROR");
    return bad?.reason ?? "";
  }
  return state === "done" || state === "stopped" ? "" : words(task.stageDisplay ?? task.stage ?? "");
}

function titleOf(prompt: string): string {
  const line = prompt.trim().split("\n")[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 77).trimEnd()}...` : line;
}

function toAsk(q: Question): WorkAsk {
  return {
    id: q.id,
    kind: q.kind as WorkAsk["kind"],
    stage: words(q.stage),
    prompt: q.prompt,
    ...(q.note && { note: q.note }),
    ...(q.outputs && { hint: q.outputs.split("\n")[0] }),
    choices: q.answers?.length ? q.answers : quoted(q.outputs ?? ""),
    openedAt: q.openedAt,
    ...(q.limit && { limit: q.limit }),
    ...(q.proposal && {
      proposal: { tasks: q.proposal.tasks, approve: q.proposal.approve, ...(q.proposal.limitUsd !== undefined && { limitUsd: q.proposal.limitUsd }) },
    }),
  };
}

/** The answers a gate names in its text, as in "'approved' to merge, or 'changes' with what to change". */
export function quoted(outputs: string): string[] {
  const found = [...(outputs.split("\n")[0] ?? "").matchAll(/(?<![\p{L}\p{N}])['"‘“]([\p{L}\p{N}][\p{L}\p{N} _-]{0,29})['"’”](?![\p{L}\p{N}])/gu)];
  const names = [...new Set(found.map((m) => m[1] ?? ""))];
  return names.length > 1 ? names : [];
}

/** The stages from the start on, in the order work reaches them. Others, such as improve, have their own start. */
export function stageOrder(config?: Config): string[] {
  const blueprint = config?.manifest.blueprint;
  const all = blueprint?.stages ?? {};
  const next = (s?: Stage): string[] => {
    if (!s?.to) return [];
    return (Array.isArray(s.to) ? s.to : [s.to]).map((e) => (typeof e === "string" ? e : e.stage));
  };
  const seen: string[] = [];
  const queue = next(blueprint?.start);
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const stage = all[name];
    if (!stage || seen.includes(name)) continue;
    seen.push(name);
    queue.push(...next(stage));
  }
  // Steps of the foreman's own, such as the last reply, are part of the conversation.
  const names = Object.keys(all);
  return seen
    .filter((name) => config?.resolved.stages?.[name]?.stage?.execution !== "inline")
    .sort((a, b) => names.indexOf(a) - names.indexOf(b));
}

export function toRuns(task: Task): WorkRun[] {
  const open = (task.questions ?? []).filter((q) => q.answer === undefined);
  const waits = new Set(open.map((q) => q.run));
  const cut = new Set(open.filter((q) => q.kind === "retry").map((q) => q.run));
  const over = task.runs[0]?.finishedAt !== undefined;
  const delivered = (task.questions ?? []).some((q) => q.kind === "reply" && q.answer === undefined);
  const last = new Map(task.runs.filter((r) => r.parent).map((r) => [r.stage, r.id]));
  return task.runs.map((r) => ({
    id: r.id,
    worker: r.scorer ? `scorer ${r.scorer}` : r.worker,
    ...(r.stage && r.parent && !r.scorer && { stage: words(r.stage) }),
    state: cut.has(r.id) ? "interrupted" : !r.parent && delivered ? "done" : runState(r, waits.has(r.id), over || (!!r.parent && !r.scorer && (r.stage !== task.stage || last.get(r.stage) !== r.id))),
    ...(r.reason && { reason: r.reason }),
    spentUsd: r.costUsd ?? 0,
    startedAt: r.createdAt,
    ...(r.finishedAt && { finishedAt: r.finishedAt }),
  }));
}

function runState(r: Run, waits: boolean, past: boolean): WorkRun["state"] {
  if (r.state === "SUCCEEDED") return "done";
  if (r.state === "FAILED" || r.state === "ERROR") return "failed";
  if (r.state === "CANCELLED") return "stopped";
  if (waits || r.state === "BLOCKED") return "waits";
  if (r.state === "QUEUED" && r.reason && !past) return "queued";
  // ofrd keeps a stage's run open for follow-ups after the stage is over.
  return past ? "done" : "working";
}

/** One run's steps, in the same form as a thread's. */
export function runFeed(events: Activity[]): FeedItem[] {
  const root = String(events.find((e) => e.kind === "repo_checked_out")?.path ?? "/workspace");
  const feed = new Feed(root);
  const note = (text: string, kind: "note" | "error" = "note") => feed.put({ id: feed.id(), kind, text });
  for (const e of events) {
    const parent_tool_use_id = e.agent ? String(e.agent) : null;
    if (e.kind === "message") feed.take({ type: "assistant", parent_tool_use_id, message: { content: [{ type: "text", text: e.text }] } });
    else if (e.kind === "tool_call")
      feed.take({ type: "assistant", parent_tool_use_id, message: { content: [{ type: "tool_use", id: e.id, name: e.name, input: e.input }] } });
    else if (e.kind === "tool_result")
      feed.take({
        type: "user",
        parent_tool_use_id,
        message: { content: [{ type: "tool_result", tool_use_id: e.id, content: e.output, is_error: e.is_error }] },
      });
    else if (e.kind === "sandbox_ready") note(`Container ready: ${e.image}`);
    else if (e.kind === "repo_checked_out") note(`Checked out ${e.repo} at ${String(e.commit).slice(0, 7)}`);
    else if (e.kind === "setup_command") {
      if (e.exit_code !== 0) note(`${e.command} ended with ${e.exit_code}\n${e.output ?? ""}`.trim(), "error");
    } else if (e.kind === "notice") note(String(e.message));
    else if (e.kind === "egress_blocked") note(`Blocked: ${e.host} is not on the list of allowed hosts`, "error");
    else if (e.kind === "retry_asked") {
      note(String(e.reason), "error");
      feed.settle();
    } else if (e.kind === "limit_reached") {
      note(capital(String(e.reason)));
      feed.settle();
    } else if (e.kind === "answered") note(`Answered: ${said(e)}`);
    else if (e.kind === "run_state") {
      if (e.reason) note(String(e.reason), "error");
      if (["SUCCEEDED", "FAILED", "ERROR", "CANCELLED"].includes(String(e.state))) feed.settle();
    }
  }
  return feed.items;
}

/** What a person answered. ofrd puts the choice in front of the words that came with it. */
function said(e: Activity): string {
  const text = String(e.answer);
  if (e.choice === "raise") return `Limit raised to $${(/[\d.]+/.exec(text)?.[0] ?? "").replace(/\.00$/, "")}`;
  if (e.choice !== "retry" && e.choice !== "stop") return text;
  const comment = text.slice(e.choice.length).replace(/^[\s:,.]+/, "");
  return [e.choice === "retry" ? "Try again" : "Stop here", comment].filter(Boolean).join(": ");
}

type StageItem = Extract<WorkItem, { kind: "stage" }>;

/** The conversation of a workstream: the person, the foreman, and a card for each visit to a stage. */
export function toItems(task: Task, activity: Activity[], config?: Config): WorkItem[] {
  const items: WorkItem[] = [];
  const root = task.runs[0]?.id;
  const scorers = new Set(task.runs.filter((r) => r.scorer).map((r) => r.id));
  const byRun = new Map<string, Activity[]>();
  const known = new Set<string>();
  let stage: StageItem | undefined;
  let inline = false;
  const open = (e: Activity, name: string, run: string | null) => {
    stage = { id: `s${e.seq}`, kind: "stage", stage: words(name), run, state: "now", startedAt: e.time, latest: [] };
    items.push(stage);
  };
  for (const e of activity) {
    if (e.run) byRun.set(e.run, [...(byRun.get(e.run) ?? []), e]);
    switch (e.kind) {
      case "task_submitted":
        items.push({ id: `m${e.seq}`, kind: "me", text: String(e.prompt) });
        break;
      case "user_message":
        items.push({ id: `m${e.seq}`, kind: "me", text: String(e.text) });
        break;
      case "your_turn":
        items.push({ id: `f${e.seq}`, kind: "foreman", text: String(e.message) });
        break;
      case "conversation_ended":
        if (e.by !== "ofrd") items.push({ id: `n${e.seq}`, kind: "note", text: "Ended" });
        break;
      case "stage_started":
        inline = e.execution === "inline";
        if (!inline) open(e, String(config?.manifest.blueprint?.stages?.[String(e.stage)]?.displayName ?? e.stage), null);
        break;
      case "stage_finished":
        if (stage && !inline && stage.state !== "done") {
          stage.state = "done";
          stage.finishedAt = e.time;
          if (e.outputs) stage.outputs = String(e.outputs);
        }
        break;
      case "gate_opened":
      case "decision_asked":
      case "limit_reached":
        if (stage && !inline) stage.state = "waits";
        break;
      case "retry_asked":
        if (stage && !inline && e.stage) {
          stage.state = "cut";
          stage.finishedAt = e.time;
        }
        break;
      case "answered":
        if (e.gate || e.stage || e.choice) items.push({ id: `a${e.seq}`, kind: "me", text: said(e) });
        if (e.choice === "retry" && e.stage && stage?.state === "cut") {
          stage.state = "now";
          delete stage.finishedAt;
        }
        if (stage?.state === "waits") stage.state = "now";
        break;
      case "run_state": {
        if (!e.run || e.run === root || scorers.has(e.run)) break;
        const first = !known.has(e.run);
        known.add(e.run);
        // Without a blueprint, a card stands for each worker the foreman starts.
        if (first && (!stage || stage.state === "done" || inline)) open(e, String(e.worker), e.run);
        else if (stage && stage.run === null) stage.run = e.run;
        if (stage?.run === e.run && ["FAILED", "ERROR", "CANCELLED"].includes(String(e.state))) {
          stage.state = "cut";
          stage.finishedAt = e.time;
        } else if (stage?.run === e.run && e.state === "SUCCEEDED" && stage.state === "now") {
          stage.state = "done";
          stage.finishedAt = e.time;
        }
        break;
      }
    }
  }
  if (task.finishedAt && stage && (stage.state === "now" || stage.state === "waits")) stage.state = "cut";
  for (const item of items) {
    if (item.kind !== "stage" || !item.run) continue;
    if (item.state === "done" && !item.outputs) item.outputs = task.runs.find((r) => r.id === item.run)?.result ?? "";
    const steps = item.state === "done" ? [] : runFeed(byRun.get(item.run) ?? []);
    if (item.state === "now" || item.state === "cut") item.latest = steps.filter((i) => i.kind === "text" || i.kind === "tool").slice(-4);
    // What a person is asked to approve.
    if (item.state === "waits") item.outputs = steps.findLast((i) => i.kind === "text")?.text ?? "";
  }
  return items;
}

export function toStages(task: Task, activity: Activity[], config?: Config): { name: string; state: StageState }[] {
  const open = new Map((task.questions ?? []).filter((q) => q.answer === undefined).map((q) => [q.stage, q.kind]));
  const state = new Map<string, StageState>();
  for (const e of activity) {
    if (e.kind === "stage_started") state.set(String(e.stage), "now");
    if (e.kind === "stage_finished") state.set(String(e.stage), "done");
  }
  return stageOrder(config).map((name) => {
    let s = state.get(name) ?? "later";
    if (s === "now" && open.has(name)) s = open.get(name) === "retry" ? "cut" : "waits";
    if (s === "now" && task.finishedAt) s = "cut";
    return { name: words(config?.manifest.blueprint?.stages?.[name]?.displayName ?? name), state: s };
  });
}

/** What a browser may show, and as what type. Agents write these files, so web pages are not among them. */
export function shownAs(mediaType: string): { shows: "picture" | "document"; type: string } | undefined {
  const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (/^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(type)) return { shows: "picture", type };
  if (type === "application/pdf") return { shows: "document", type };
  if (["text/plain", "text/markdown", "text/csv", "application/json"].includes(type)) return { shows: "document", type: "text/plain; charset=utf-8" };
  return undefined;
}

/** The newest version of each thing that was handed over, in the order of their first. */
export function toDelivered(task: Task): Delivered[] {
  const found = new Map<string, Delivered>();
  for (const d of task.deliverables ?? []) {
    const shown = d.file && shownAs(d.file.mediaType);
    found.set(d.title, {
      id: d.id,
      title: d.title,
      versions: (found.get(d.title)?.versions ?? 0) + 1,
      ...(d.file && { file: { name: d.file.name, size: d.file.sizeBytes, ...(shown && { shows: shown.shows }) } }),
      ...(d.url && /^https?:\/\//.test(d.url) && { url: d.url }),
    });
  }
  return [...found.values()];
}

/** Pull requests that the foreman or a stage names. */
export function pullRequests(items: WorkItem[]): string[] {
  const text = items.map((i) => (i.kind === "foreman" ? i.text : i.kind === "stage" ? (i.outputs ?? "") : "")).join("\n");
  return [...new Set(text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g) ?? [])];
}
