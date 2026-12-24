import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiffFile, NewTestTask, QualityView, Round, RoundPage, Tally, TestTask } from "../shared/types.ts";
import { readDraft } from "./draft-spec.ts";
import { Problem } from "./errors.ts";
import { readRepo } from "./git.ts";
import { type FactoryView, type Ofr, type Task, tooOld } from "./ofr.ts";
import { type Ran, run as runProgram } from "./run.ts";
import { foldersIn, makeFolders, readTests, removeTest, writeTest } from "./test-tasks.ts";
import { capital, words } from "./work-view.ts";

const at = (name: string) => `/factories/${encodeURIComponent(name)}`;

type Settings = { roundLimitUsd?: number | null; visibleTests?: string | null; hiddenTests?: string | null };
type TestRun = { name: string; hidden: boolean; changed: boolean; task?: string; passed?: boolean };
type ByVersion<T> = { current: T; changed: T };
type TaskTally = { passes: number; runs: number; averageCostUsd: number; averageSeconds: number };
export type OfrRound = {
  task: string;
  factory: string;
  state: Task["state"];
  startedAt: string;
  finishedAt?: string;
  commit?: string;
  spentUsd: number;
  pullRequest?: string;
  result?: string;
  comparison?: {
    id: string;
    commit: string;
    state: Task["state"];
    error?: string;
    runs: TestRun[];
    result?: { runsPerTask: number; current: { costUsd: number }; changed: { costUsd: number }; visible: Record<string, ByVersion<TaskTally>>; costPerSuccessChangePercent?: number };
  };
};
type Pull = { title: string; body: string; state: string; headRefOid: string };
type Score = { task: string; scorer: string; unit: unknown; label?: string; passed?: boolean; createdAt: string };

const ended = (state: Task["state"]) => ["SUCCEEDED", "FAILED", "ERROR", "CANCELLED"].includes(state);

/** How often each version passed, by test task or, without a name, in all. */
export function tally(runs: TestRun[], name?: string): ByVersion<Tally> {
  const count = (changed: boolean) => {
    const mine = runs.filter((r) => r.changed === changed && (name === undefined || r.name === name));
    return { passes: mine.filter((r) => r.passed).length, runs: mine.length };
  };
  return { current: count(false), changed: count(true) };
}

export function toRound(r: OfrRound, number: number, pull?: Pull): Round {
  const c = r.comparison;
  const judged = c?.runs.filter((x) => x.passed !== undefined).length ?? 0;
  const state: Round["state"] = !ended(r.state)
    ? c && c.state === "INPROGRESS"
      ? "comparing"
      : r.state === "BLOCKED"
        ? "asks"
        : "working"
    : pull?.state === "MERGED"
      ? "adopted"
      : pull?.state === "CLOSED"
        ? "dropped"
        : r.pullRequest
          ? "waits"
          : c?.state === "FAILED" || r.state !== "SUCCEEDED"
            ? "failed"
            : "nothing";
  return {
    id: r.task,
    number,
    title: pull?.title ?? "",
    state,
    startedAt: r.startedAt,
    spentUsd: r.spentUsd,
    ...(c?.state === "INPROGRESS" && { progress: { done: judged, all: c.runs.length } }),
    ...(c?.result && { passed: tally(c.runs) }),
  };
}

/** `git diff`'s text by file. */
export function readDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    const start = /^diff --git a\/.* b\/(.*)$/.exec(line);
    if (start) {
      files.push({ path: start[1] ?? "", lines: [] });
      inside = false;
    } else if (line.startsWith("@@")) {
      if (inside) files.at(-1)?.lines.push({ sign: " ", text: "…" });
      inside = true;
    } else if (inside && /^[-+ ]/.test(line)) files.at(-1)?.lines.push({ sign: line[0] as "+" | "-" | " ", text: line.slice(1) });
  }
  return files;
}

/** How a factory's work is judged, and how the factory makes itself better. */
export class Rounds {
  readonly #ofr: Ofr;
  readonly #tests: string;
  readonly #run: typeof runProgram;
  constructor(ofr: Ofr, tests: string, run: typeof runProgram = runProgram) {
    this.#ofr = ofr;
    this.#tests = tests;
    this.#run = run;
  }

  async quality(name: string): Promise<QualityView> {
    const [view, settings, rounds, scores, busy] = await Promise.all([
      this.#ofr.get<FactoryView>(at(name)),
      this.#settings(name),
      this.#rounds(name),
      this.#ofr.get<Score[]>(`${at(name)}/scores?limit=200`).catch(() => []),
      this.#ofr.get<Task[]>(`/tasks?factory=${encodeURIComponent(name)}&state=QUEUED,INPROGRESS,BLOCKED`),
    ]);
    const { improves, starts, scorers } = readDraft(view.path);
    const start = starts.find((s) => s.name === improves?.start);
    const { tasks, unread } = readTests({ visible: settings.visibleTests, hidden: settings.hiddenTests });
    const pulls = await Promise.all(rounds.slice(0, 10).map((r) => this.#pull(r)));
    const starting = busy.find((t) => improves && !t.trial && t.target?.stage === improves.stage && !rounds.some((r) => r.task === t.id));
    const last = rounds.find((r) => r.comparison?.result)?.comparison;
    return {
      improves: improves && { stage: improves.stage, ...(start && { start: { name: start.name, title: start.title, on: start.on, ...(start.cron && { cron: start.cron }) } }) },
      canRun: rounds !== UNKNOWN,
      scorers: scorers.map((s) => ({ name: s.name, about: s.about, results: lately(scores.filter((x) => x.scorer === s.name)) })),
      roundLimitUsd: settings.roundLimitUsd ?? null,
      ...(settings.visibleTests && { folder: settings.visibleTests.replace(/\/visible$/, "") }),
      tests: tasks.map((t) => {
        const now = last && tally(last.runs, t.id).current;
        return { ...t, ...(now?.runs && { now }) };
      }),
      ...(unread && { unread }),
      ...(starting && { starting: starting.id }),
      rounds: rounds.map((r, i) => toRound(r, rounds.length - i, pulls[i])),
    };
  }

  async round(id: string): Promise<RoundPage> {
    const r = await this.#round(id);
    const [rounds, settings, pull, diff, repo] = await Promise.all([this.#rounds(r.factory), this.#settings(r.factory), this.#pull(r), this.#diff(r), this.#repo(r.factory)]);
    const { tasks } = readTests({ visible: settings.visibleTests, hidden: settings.hiddenTests });
    const c = r.comparison;
    const round = toRound(r, rounds.length - rounds.findIndex((x) => x.task === r.task), pull);
    const names = [...new Map(c?.runs.map((x) => [x.name, x.hidden]) ?? [])];
    const inUse = isIn(repo, r.pullRequest);
    return {
      ...round,
      factory: r.factory,
      why: pull?.body.trim() || (r.result ?? "").trim(),
      ...(c?.error && { error: c.error }),
      ...(r.pullRequest && { url: r.pullRequest }),
      tests: c
        ? names.map(([name, hidden]) => ({ title: tasks.find((t) => t.id === name.replace(/ \(.*\)$/, "") && t.hidden === hidden)?.title ?? capital(words(name.split("/").at(-1) ?? name)), hidden, ...tally(c.runs, name) }))
        : [],
      ...(c?.result && { cost: averages(c.result, c.runs.length / 2) }),
      diff,
      ...(pull?.state === "OPEN" && inUse && c?.state === "SUCCEEDED" && round.state === "waits" && { canDecide: { head: pull.headRefOid, isCompared: pull.headRefOid.startsWith(c.commit) || c.commit.startsWith(pull.headRefOid) } }),
    };
  }

  async start(name: string, key: string): Promise<{ id: string }> {
    const view = await this.#ofr.get<FactoryView>(at(name));
    const { improves } = readDraft(view.path);
    if (!improves) throw new Problem("This factory has no stage that improves it.", 409);
    const task = await this.#ofr.post<Task>(`${at(name)}/tasks`, { stage: improves.stage, prompt: "Run an improvement round on this factory." }, { "idempotency-key": key });
    return { id: task.id };
  }

  /** Merges exactly what was looked at. */
  async adopt(id: string, head: string): Promise<void> {
    const { url, factory } = await this.#decidable(id);
    let done: Ran | undefined;
    // A repository can allow only some of the ways to merge.
    for (const way of ["--squash", "--merge", "--rebase"]) {
      done = await this.#run("gh", ["pr", "merge", url, way, "--match-head-commit", head], tmpdir(), 60_000);
      if (done.code === 0 || !/not allowed/i.test(done.err)) break;
    }
    if (done?.code !== 0) throw new Problem(`GitHub did not merge it. ${done?.err.trim().split("\n")[0] ?? ""}`.trim(), 502);
    // The factory takes the new version at once, or by itself later.
    await this.#ofr.post(`${at(factory)}/update`).catch(() => undefined);
    await this.#end(id);
  }

  /** Closes it. The reason stays there, because later rounds read it. */
  async drop(id: string, why: string): Promise<void> {
    const { url } = await this.#decidable(id);
    const done = await this.#run("gh", ["pr", "close", url, "--comment", why.trim() ? `Dropped: ${why.trim()}` : "Dropped by the owner, without a reason."], tmpdir(), 60_000);
    if (done.code !== 0) throw new Problem(`GitHub did not close it. ${done.err.trim().split("\n")[0] ?? ""}`.trim(), 502);
    await this.#end(id);
  }

  async setLimit(name: string, usd: number | null): Promise<void> {
    await this.#ofr.patch(`${at(name)}/settings`, { roundLimitUsd: usd }).catch(tooOld);
  }
  async useFolder(name: string, folder: string): Promise<void> {
    const { visible, hidden } = foldersIn(folder);
    await this.#ofr.patch(`${at(name)}/settings`, { visibleTests: visible, hiddenTests: hidden }).catch(tooOld);
  }

  async saveTest(name: string, task: NewTestTask, was?: Pick<TestTask, "id" | "hidden">): Promise<void> {
    const folders = await this.#folders(name);
    const to = task.hidden ? folders.hidden : folders.visible;
    if (was && was.hidden === task.hidden) writeTest(to, task, was.id);
    else {
      writeTest(to, task);
      if (was) removeTest(was.hidden ? folders.hidden : folders.visible, was.id);
    }
  }
  async removeTest(name: string, was: Pick<TestTask, "id" | "hidden">): Promise<void> {
    const folders = await this.#folders(name);
    removeTest(was.hidden ? folders.hidden : folders.visible, was.id);
  }

  /** The two folders, made in the app's own data the first time. Nothing of them is in the factory, where its workers could read it. */
  async #folders(name: string): Promise<{ visible: string; hidden: string }> {
    const settings = await this.#settings(name);
    if (settings.visibleTests && settings.hiddenTests) return { visible: settings.visibleTests, hidden: settings.hiddenTests };
    const made = makeFolders(join(this.#tests, name.replace(/[^\w.-]/g, "-")));
    const folders = { visible: settings.visibleTests ?? made.visible, hidden: settings.hiddenTests ?? made.hidden };
    await this.#ofr.patch(`${at(name)}/settings`, { visibleTests: folders.visible, hiddenTests: folders.hidden }).catch(tooOld);
    return folders;
  }

  #settings = (name: string): Promise<Settings> => this.#ofr.get<Settings>(`${at(name)}/settings`).catch(() => ({}));
  /** An older ofrd has no rounds. */
  async #rounds(name: string): Promise<OfrRound[]> {
    const all = await this.#ofr.get<OfrRound[]>(`${at(name)}/rounds`).catch(() => UNKNOWN);
    return all === UNKNOWN ? all : Promise.all(all.map((r) => this.#settled(r)));
  }
  /** ofr keeps the talk with a finished round's foreman open for more words. For its owner, the round is over. */
  async #settled(r: OfrRound): Promise<OfrRound> {
    if (r.state !== "BLOCKED") return r;
    const { questions = [] } = await this.#ofr.get<Task>(`/tasks/${encodeURIComponent(r.task)}`);
    const open = questions.filter((q) => q.answer === undefined);
    return open.length && open.every((q) => q.kind === "reply") ? { ...r, state: "SUCCEEDED" } : r;
  }
  #round = async (id: string): Promise<OfrRound> => this.#settled(await this.#ofr.get<OfrRound>(`/rounds/${encodeURIComponent(id)}`));
  /** Ends that talk, once there is nothing left to decide. */
  #end = (id: string): Promise<unknown> => this.#ofr.post(`/tasks/${encodeURIComponent(id)}/end`).catch(() => undefined);

  async #pull(r: OfrRound): Promise<Pull | undefined> {
    if (!r.pullRequest) return;
    const { code, out } = await this.#run("gh", ["pr", "view", r.pullRequest, "--json", "title,body,state,headRefOid"], tmpdir(), 30_000);
    return code === 0 ? (JSON.parse(out) as Pull) : undefined;
  }
  async #diff(r: OfrRound): Promise<DiffFile[]> {
    if (!r.pullRequest) return [];
    const { code, out } = await this.#run("gh", ["pr", "diff", r.pullRequest], tmpdir(), 30_000);
    return code === 0 ? readDiff(out) : [];
  }
  async #repo(name: string): Promise<string | null> {
    const view = await this.#ofr.get<FactoryView>(at(name));
    return view.github?.repo ?? (await readRepo(view.path)).repo;
  }

  /** A worker names the pull request, so it is only touched when it is in the factory's own repository. */
  async #decidable(id: string): Promise<{ url: string; factory: string }> {
    const r = await this.#round(id);
    if (!r.pullRequest || !ended(r.state)) throw new Problem("This round has nothing to decide yet.", 409);
    if (!isIn(await this.#repo(r.factory), r.pullRequest)) throw new Problem("This pull request is not in the factory's own repository. Decide on it on GitHub.", 409);
    return { url: r.pullRequest, factory: r.factory };
  }
}

const UNKNOWN: OfrRound[] = [];
const isIn = (repo: string | null, url = "") => repo !== null && new RegExp(`^https://github\\.com/${repo.replace(/[.]/g, "\\.")}/pull/\\d+$`, "i").test(url);

function averages(result: NonNullable<NonNullable<OfrRound["comparison"]>["result"]>, runs: number): RoundPage["cost"] {
  const visible = Object.values(result.visible);
  const seconds = (v: "current" | "changed") => (visible.length ? visible.reduce((sum, t) => sum + t[v].averageSeconds, 0) / visible.length : 0);
  return {
    current: { usd: runs ? result.current.costUsd / runs : 0, seconds: seconds("current") },
    changed: { usd: runs ? result.changed.costUsd / runs : 0, seconds: seconds("changed") },
  };
}

/** The labels of the last six judged pieces of work, the most common first. */
function lately(scores: Score[]): { label: string; count: number; passed: boolean }[] {
  const found = new Map<string, { label: string; count: number; passed: boolean }>();
  for (const s of scores.filter((x) => x.label).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6)) {
    const known = found.get(s.label ?? "") ?? { label: s.label ?? "", count: 0, passed: s.passed ?? false };
    known.count++;
    found.set(known.label, known);
  }
  return [...found.values()].sort((a, b) => b.count - a.count);
}
