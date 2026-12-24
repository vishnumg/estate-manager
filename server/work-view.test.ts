import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { Activity, Config, Task } from "./ofr.ts";
import { pullRequests, quoted, shownAs, stageOrder, toDelivered, toItems, toRuns, toStages, toWorkstream } from "./work-view.ts";

// Recorded from a real ofrd.
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const done: Task = JSON.parse(read("done-task.json"));
const activity: Activity[] = read("done-activity.jsonl").trim().split("\n").map((l) => JSON.parse(l));
const config: Config = JSON.parse(read("config.json"));
const [cut]: Task[] = JSON.parse(read("interrupted-tasks.json"));

/** The task as it was after this many events. */
function at(count: number): [Task, Activity[]] {
  const seen = activity.slice(0, count);
  const answered = seen.some((e) => e.kind === "answered");
  const over = seen.some((e) => e.kind === "your_turn");
  const questions = (done.questions ?? [])
    .filter((q) => (q.kind === "gate" ? seen.some((e) => e.kind === "gate_opened") : over))
    .map(({ answer, ...q }) => (answered && answer ? { ...q, answer } : q));
  const runs = done.runs.filter((r) => seen.some((e) => e.run === r.id));
  return [{ ...done, questions, runs, state: "INPROGRESS", stage: answered ? "build" : "plan" }, seen];
}
const upTo = (kind: string) => at(activity.findIndex((e) => e.kind === kind) + 1);

test("a delivered workstream", () => {
  expect(toWorkstream(done, "p")).toMatchObject({ title: "Add a page", state: "done", asks: [], project: "p" });
  expect(toStages(done, activity, config)).toEqual([
    { name: "plan", state: "done" },
    { name: "build", state: "done" },
  ]);
  expect(toItems(done, activity, config).map((i) => (i.kind === "stage" ? `${i.stage}: ${i.state}` : `${i.kind}: ${i.text.split("\n")[0]}`))).toEqual([
    "me: Add a page",
    "plan: done",
    "me: approved",
    "build: done",
    "foreman: The new page is ready.",
  ]);
  expect(toRuns(done).map((r) => `${r.worker} ${r.state}`)).toEqual(["foreman done", "planner done", "builder done"]);
});

test("a plan that waits for approval", () => {
  const [task, seen] = upTo("gate_opened");
  const work = toWorkstream(task, null);
  expect(work).toMatchObject({ state: "asks", about: "plan", source: "You", updatedAt: work.asks[0]?.openedAt });
  expect(work.asks).toMatchObject([{ kind: "gate", prompt: "Approve this plan?", choices: ["approved", "changes"] }]);
  expect(toStages(task, seen, config).map((s) => s.state)).toEqual(["waits", "later"]);
  expect(toItems(task, seen, config).at(-1)).toMatchObject({ state: "waits", outputs: expect.stringContaining("One new page") });
});

test("a stage that works now, with its last steps", () => {
  const [task, seen] = at(activity.findIndex((e) => e.text === "Making the page.") + 1);
  expect(toWorkstream(task, null).state).toBe("working");
  expect(toStages(task, seen, config).map((s) => s.state)).toEqual(["done", "now"]);
  expect(toItems(task, seen, config).at(-1)).toMatchObject({ stage: "build", state: "now", latest: [{ kind: "text", text: "Making the page." }] });
});

test("work that was cut off is interrupted, not failed", () => {
  if (!cut) throw new Error("no fixture");
  expect(toWorkstream(cut, null)).toMatchObject({ state: "interrupted", about: "interrupted: ofrd stopped during this turn" });
  const failed = { ...cut, runs: cut.runs.map((r) => ({ ...r, state: "FAILED" as const, reason: "no" })) };
  expect(toWorkstream(failed, null)).toMatchObject({ state: "failed", about: "no" });
  const retry = { id: "q", run: "r", kind: "retry" as const, stage: "build", prompt: "Try again?", openedAt: "" };
  expect(toWorkstream({ ...done, questions: [retry] }, null)).toMatchObject({ state: "interrupted", about: "Try again?" });
});

test("cut-off work asks, and goes on in the same card", () => {
  const [task, seen] = at(activity.findIndex((e) => e.text === "Making the page.") + 1);
  const run = task.runs.at(-1)?.id ?? "";
  const event = (kind: string, more: object): Activity => ({ seq: 900 + seen.length, time: "2026-12-24T20:20:00Z", task: task.id, run, kind, ...more });
  const reason = "interrupted: ofrd stopped during this turn";
  const question = { id: "q", run, kind: "retry" as const, stage: "build", prompt: reason, answers: ["retry", "stop"], openedAt: "" };
  const cutOff = { ...task, state: "BLOCKED" as const, questions: [...(task.questions ?? []), question] };
  const asked = [...seen, event("retry_asked", { question: "q", stage: "build", reason })];
  expect(toWorkstream(cutOff, null).asks).toMatchObject([{ kind: "retry", choices: ["retry", "stop"] }]);
  expect(toStages(cutOff, asked, config).map((s) => s.state)).toEqual(["done", "cut"]);
  expect(toRuns(cutOff).at(-1)?.state).toBe("interrupted");
  expect(toItems(cutOff, asked, config).at(-1)).toMatchObject({ stage: "build", state: "cut", latest: [{ text: "Making the page." }] });

  const answered = [...asked, event("answered", { question: "q", stage: "build", answer: "retry use less", choice: "retry" })];
  const items = toItems(task, answered, config);
  expect(items.at(-1)).toMatchObject({ kind: "me", text: "Try again: use less" });
  expect(items.at(-2)).toMatchObject({ stage: "build", state: "now" });
  expect(toStages(task, answered, config).map((s) => s.state)).toEqual(["done", "now"]);
});

test("work at its limit waits, and says what was allowed", () => {
  const [task, seen] = at(activity.findIndex((e) => e.text === "Making the page.") + 1);
  const run = task.runs.at(-1)?.id ?? "";
  const limit = { on: "month" as const, limitUsd: 150, spentUsd: 151 };
  const question = { id: "q", run, kind: "limit" as const, stage: "build", prompt: "", answers: ["raise", "stop"], openedAt: "", limit };
  const paused = { ...task, limitUsd: 10, state: "BLOCKED" as const, questions: [...(task.questions ?? []), question] };
  const event = (kind: string, more: object): Activity => ({ seq: 900 + seen.length, time: "", task: task.id, run, kind, ...more });
  const asked = [...seen, event("limit_reached", { question: "q", stage: "build", reason: "limit", limit })];
  expect(toWorkstream(paused, null)).toMatchObject({ state: "asks", limitUsd: 10, asks: [{ kind: "limit", limit }] });
  expect(toStages(paused, asked, config).map((s) => s.state)).toEqual(["done", "waits"]);
  expect(toItems(paused, asked, config).at(-1)).toMatchObject({ stage: "build", state: "waits" });
  const answered = [...asked, event("answered", { question: "q", stage: "build", answer: "raise to $300.00", choice: "raise" })];
  expect(toItems(task, answered, config).slice(-2)).toMatchObject([{ stage: "build", state: "now" }, { kind: "me", text: "Limit raised to $300" }]);
});

test("the answers a gate names become buttons", () => {
  expect(quoted("'approved' to merge, or 'changes' with what to change.")).toEqual(["approved", "changes"]);
  expect(quoted("Say what's wrong, and don't hold back.")).toEqual([]);
  expect(quoted("'approved' is the only word")).toEqual([]);
  const [task] = upTo("gate_opened");
  const questions = task.questions?.map((q) => ({ ...q, answers: ["yes", "no"] })) ?? [];
  expect(toWorkstream({ ...task, questions }, null).asks[0]?.choices).toEqual(["yes", "no"]);
});

test("stages with a start of their own are left out, and loops end", () => {
  const stages = { a: { to: [{ stage: "b" }, { stage: "a" }] }, b: { to: [{ stage: "a" }, { stage: "end" }] }, improve: { to: "end" } };
  expect(stageOrder({ manifest: { blueprint: { start: { to: "a" }, stages } }, resolved: {} })).toEqual(["a", "b"]);
  expect(stageOrder(undefined)).toEqual([]);
});

test("without a blueprint, each worker gets a card", () => {
  const events = activity.filter((e) => !e.kind.startsWith("stage_"));
  const items = toItems(done, events, undefined).filter((i) => i.kind === "stage");
  expect(items[0]).toMatchObject({ stage: "planner" });
});

test("finds pull requests once each", () => {
  const url = "https://github.com/a/b/pull/7";
  expect(pullRequests([{ id: "1", kind: "foreman", text: `See ${url}. (${url})` }])).toEqual([url]);
});

test("what agents handed over, the newest version of each", () => {
  const file = (name: string, mediaType: string) => ({ file: { name, mediaType, sizeBytes: 5 } });
  const at = { run: "r", deliveredAt: "2026-01-01T00:00:00Z" };
  expect(
    toDelivered({
      ...done,
      deliverables: [
        { id: "1", title: "Book", ...file("a.pdf", "application/pdf"), ...at },
        { id: "2", title: "Site", url: "https://example.com", ...at },
        { id: "3", title: "Book", ...file("b.pdf", "application/pdf"), ...at },
        { id: "4", title: "Bad", url: "javascript:alert(1)", ...at },
      ],
    }),
  ).toEqual([
    { id: "3", title: "Book", versions: 2, file: { name: "b.pdf", size: 5, shows: "document" } },
    { id: "2", title: "Site", versions: 1, url: "https://example.com" },
    { id: "4", title: "Bad", versions: 1 },
  ]);
  expect(toDelivered(done)).toEqual([]);
  expect(shownAs("text/html")).toBeUndefined();
  expect(shownAs("text/markdown; charset=utf-8")?.type).toBe("text/plain; charset=utf-8");
});

test("work that waits for room says so", () => {
  const reason = "3 runs are working, which is the most at once";
  const [task] = upTo("answered");
  const [foreman, ...rest] = task.runs;
  const run = { ...foreman!, id: "next", parent: foreman!.id, worker: "builder", stage: "build", state: "QUEUED" as const };
  delete run.finishedAt;
  const waits = { ...task, runs: [foreman!, ...rest, { ...run, reason }] };
  expect(toWorkstream(waits, null)).toMatchObject({ state: "working", queued: reason });
  expect(toRuns(waits).at(-1)?.state).toBe("queued");
  expect(toWorkstream({ ...task, runs: [foreman!, ...rest, run] }, null).queued).toBeUndefined();
});
