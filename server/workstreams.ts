import type { IncomingMessage } from "node:http";
import { userInfo } from "node:os";
import type { Factory, FactoryCheck, FactorySpending, Limits, ListCount, Missed, PretendPull, Project, RunDetail, WorkAnswer, Workstream, WorkstreamDetail } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import type { Hub } from "./hub.ts";
import type { Activity, Config, FactoryView, Ofr, Task } from "./ofr.ts";
import { tooOld } from "./ofr.ts";
import { githubPlace } from "../shared/github.ts";
import { readMissed, toFactory } from "./factories.ts";
import { readDiff } from "./rounds.ts";
import { type Need, placeFor } from "./secrets.ts";
import type { Store } from "./store.ts";
import { readCounts } from "./task-lists.ts";
import { pullRequests, runFeed, shownAs, toDelivered, toItems, toRuns, toStages, toWorkstream } from "./work-view.ts";

/** Says which project started a task, also when the project has no repository. */
const LABEL = "estate-manager-project";

type Score = { scorer: string; status: "pending" | "done" | "error"; label?: string; passed?: boolean; reasoning?: string; error?: string };
type SealedPull = { repository: string; number: number; title: string; body: string; state: string; branch: string; base: string; diff: string };

/** A task's activity, read once and then followed. */
type Log = { events: Activity[]; ready: Promise<void>; stop: AbortController };

export type WorkOptions = { everyMs?: number };

/** The tasks and factories of ofrd, as the app shows them. Nothing of them is stored here. */
export class Workstreams {
  readonly #ofr: Ofr;
  readonly #store: Store;
  readonly #hub: Hub;
  readonly #changed: () => void;
  readonly #everyMs: number;
  readonly #configs = new Map<string, { at: number; config: Promise<Config | undefined> }>();
  readonly #logs = new Map<string, Log>();
  #tasks: Task[] = [];
  #last = "";
  #timer?: NodeJS.Timeout;
  #reading?: Promise<void>;
  up = false;
  factories: Factory[] = [];
  list: Workstream[] = [];
  tries: Workstream[] = [];
  missed: Missed[] = [];
  lists: ListCount[] = [];

  constructor(ofr: Ofr, store: Store, hub: Hub, changed: () => void, options: WorkOptions = {}) {
    this.#ofr = ofr;
    this.#store = store;
    this.#hub = hub;
    this.#changed = changed;
    this.#everyMs = options.everyMs ?? 1_500;
  }

  /** Read now, and from then on again and again. */
  async begin(): Promise<void> {
    await this.refresh();
    this.#timer = setTimeout(() => void this.begin(), this.#everyMs);
    this.#timer.unref();
  }

  close(): void {
    clearTimeout(this.#timer);
    for (const log of this.#logs.values()) log.stop.abort();
    this.#logs.clear();
  }

  refresh(): Promise<void> {
    this.#reading ??= this.#read().finally(() => (this.#reading = undefined));
    return this.#reading;
  }

  async detail(id: string): Promise<WorkstreamDetail> {
    const [task, activity] = await Promise.all([this.#ofr.get<Task>(`/tasks/${encodeURIComponent(id)}`), this.#activity(id)]);
    const config = task.try ? this.#tryOf(task)?.config : await this.#config(task.factory);
    const items = toItems(task, activity, config);
    const delivered = toDelivered(task);
    return {
      workstream: this.#view(task),
      stages: toStages(task, activity, config),
      items,
      runs: toRuns(task),
      delivered,
      links: pullRequests(items).filter((l) => !delivered.some((d) => d.url === l)),
      ...(task.try && { tried: await this.#tried(id) }),
    };
  }

  /** What it was asked, and the commits its repositories were at: enough to do it again as a test. */
  async startedFrom(id: string): Promise<{ title: string; request: string; repos: string[] }> {
    const [task, activity] = await Promise.all([this.#ofr.get<Task>(`/tasks/${encodeURIComponent(id)}`), this.#activity(id)]);
    const repos = (task.repos ?? []).flatMap(({ owner, name }) => {
      const first = activity.find((e) => e.kind === "repo_checked_out" && String(e.repo).toLowerCase().endsWith(`${owner}/${name}`.toLowerCase()));
      return typeof first?.commit === "string" ? [`github.com:${owner}/${name}@${first.commit}`] : [];
    });
    return { title: toWorkstream(task, null).title, request: task.prompt, repos };
  }

  /** A delivered file. `type` is there when a browser may show it. */
  async file(id: string, deliverable: string, signal: AbortSignal): Promise<{ name: string; size: number; type?: string; body: IncomingMessage }> {
    const path = `/tasks/${encodeURIComponent(id)}`;
    const file = (await this.#ofr.get<Task>(path)).deliverables?.find((d) => d.id === deliverable)?.file;
    if (!file) throw new Problem("This file does not exist.", 404);
    const body = await this.#ofr.bytes(`${path}/deliverables/${encodeURIComponent(deliverable)}`, signal);
    const type = shownAs(file.mediaType)?.type;
    return { name: file.name, size: file.sizeBytes, ...(type && { type }), body };
  }

  async run(id: string, run: string): Promise<RunDetail> {
    const [task, activity] = await Promise.all([this.#ofr.get<Task>(`/tasks/${encodeURIComponent(id)}`), this.#activity(id)]);
    const view = toRuns(task).find((r) => r.id === run);
    if (!view) throw new Problem("This run does not exist.", 404);
    const events = activity.filter((e) => e.run === run);
    const model = events.findLast((e) => e.kind === "harness_started")?.model;
    return {
      workstream: this.#view(task),
      run: view,
      ...(model ? { model: String(model) } : {}),
      feed: runFeed(events),
    };
  }

  /** What the factory lacks to work on the project. */
  async check(factory: string, project: string): Promise<FactoryCheck> {
    type Missing = { names: string[]; role: NonNullable<Need["role"]>; required: boolean; workers?: string[]; error?: string };
    // An older ofrd has no limits, and can start all the same.
    const settings = this.#ofr.get<Limits>(`/factories/${encodeURIComponent(factory)}/settings`).catch(() => undefined);
    const answer = await this.#ofr.post<{ ready: boolean; missing: Missing[] }>(`/factories/${encodeURIComponent(factory)}/check`, {
      repos: this.#repos(this.#project(project)),
    });
    const limits = await settings;
    return {
      ready: answer.ready,
      ...(limits && { taskLimitUsd: limits.taskLimitUsd }),
      missing: answer.missing.map((m) => ({
        names: m.names,
        login: m.role === "harnessLogin",
        for: placeFor(m.names[0] ?? "", m.role, factory),
        required: m.required,
        clones: m.role === "cloneToken",
        workers: m.workers ?? [],
        ...(m.error && { error: m.error }),
      })),
    };
  }

  /** `key` makes pressing Start twice, or again after a lost answer, one workstream. */
  async start(factory: string, project: string, prompt: string, key: string): Promise<Workstream> {
    if (!prompt.trim()) throw new Problem("Say what it should do.");
    const repos = this.#repos(this.#project(project));
    const task = await this.#ofr.post<Task>(
      `/factories/${encodeURIComponent(factory)}/tasks`,
      { prompt: prompt.trim(), repos, labels: { [LABEL]: project } },
      { "idempotency-key": key },
    );
    await this.refresh();
    return toWorkstream(task, project);
  }

  /** The same request to the same factory, from the beginning. */
  async startOver(id: string, key: string): Promise<Workstream> {
    const task = await this.#ofr.get<Task>(`/tasks/${encodeURIComponent(id)}`);
    const again = await this.#ofr.post<Task>(
      `/factories/${encodeURIComponent(task.factory)}/tasks`,
      { prompt: task.prompt, repos: task.repos ?? [], labels: task.labels ?? {} },
      { "idempotency-key": key },
    );
    await this.refresh();
    return toWorkstream(again, this.#projectOf(again));
  }

  async say(id: string, text: string): Promise<void> {
    if (!text.trim()) throw new Problem("Write a message first.");
    await this.#ofr.post(`/tasks/${encodeURIComponent(id)}/messages`, { text: text.trim(), by: me() });
    await this.refresh();
  }

  async answer(id: string, question: string, answer: WorkAnswer): Promise<void> {
    const text = answer.text?.trim();
    if (!answer.choice && !text) throw new Problem("Write an answer first.");
    const path = `/tasks/${encodeURIComponent(id)}`;
    const q = (await this.#ofr.get<Task>(path)).questions?.find((x) => x.id === question);
    if (!q || q.answer !== undefined) throw new Problem("Already answered.", 409);
    // Buttons that the app read from a gate's text are words to ofrd.
    const own = answer.choice !== undefined && !!q.answers?.includes(answer.choice);
    await this.#ofr.post(`${path}/questions/${encodeURIComponent(q.id)}`, {
      ...(own ? { choice: answer.choice, ...(text && { answer: text }), ...(answer.limitUsd !== undefined && { limitUsd: answer.limitUsd }) } : { answer: [answer.choice, text].filter(Boolean).join(": ") }),
      by: me(),
    });
    await this.refresh();
  }

  /** Stop the work, or close a conversation that has delivered. */
  async stop(id: string): Promise<void> {
    const path = `/tasks/${encodeURIComponent(id)}`;
    const work = toWorkstream(await this.#ofr.get<Task>(path), null);
    if (work.finishedAt) return;
    if (work.state === "done") await this.#ofr.post(`${path}/end`, { by: me() });
    else await this.#ofr.delete(path);
    await this.refresh();
  }

  /** What each factory has spent this month, and may spend. */
  spending(): Promise<FactorySpending[]> {
    return Promise.all(
      this.factories.map(async ({ name }) => ({
        ...(await this.#ofr.get<Omit<FactorySpending, "factory">>(`/factories/${encodeURIComponent(name)}/settings`).catch(tooOld)),
        factory: name,
      })),
    );
  }

  async setLimits(factory: string, limits: Limits): Promise<void> {
    await this.#ofr.patch(`/factories/${encodeURIComponent(factory)}/settings`, limits).catch(tooOld);
  }

  /** A factory's files changed, so what was read of them is old. */
  forget(): void {
    this.#configs.clear();
  }

  async addFactory(from: { path: string } | { github: string }): Promise<Factory> {
    const place = "github" in from ? { github: githubPlace(from.github) } : from;
    const view = await this.#ofr.post<FactoryView>("/factories", place).catch((e) => {
      if (e instanceof Problem && "github" in from && /missing field `path`/.test(e.message))
        throw new Problem("The Open Factory Runtime that is running is too old for factories from GitHub. Run ./install.sh in the estate-manager folder, which updates and restarts it.", 409);
      throw e;
    });
    this.forget();
    await this.refresh();
    return toFactory(view);
  }

  async removeFactory(name: string): Promise<void> {
    await this.#ofr.delete(`/factories/${encodeURIComponent(name)}`);
    await this.refresh();
  }

  // ---

  async #read(): Promise<void> {
    try {
      const [tasks, factories, missed, lists, tries] = await Promise.all([
        this.#ofr.get<Task[]>("/tasks?limit=200"),
        this.#ofr.get<FactoryView[]>("/factories"),
        readMissed(this.#ofr),
        readCounts(this.#ofr, this.#store.data.projects),
        this.#store.data.drafts.some((d) => d.tries?.length) ? this.#ofr.get<Task[]>("/tasks?tries=true&limit=200") : [],
      ]);
      this.missed = missed;
      this.lists = lists;
      this.up = true;
      // Test runs of an improvement round are not somebody's work.
      this.#tasks = tasks.filter((t) => !t.trial);
      this.factories = factories.map(toFactory);
      this.list = this.#tasks.map((t) => this.#view(t));
      this.tries = tries.filter((t) => t.try && this.#tryOf(t)).map((t) => this.#view(t));
    } catch (error) {
      // What was read last stays on the page, marked as old.
      this.up = false;
      if (!(error instanceof Problem)) console.error(error);
    }
    const now = JSON.stringify([this.up, this.factories, this.list, this.tries, this.missed, this.lists]);
    if (now === this.#last) return;
    this.#last = now;
    this.#changed();
  }

  /** A factory's configuration. Read again after a while, because its files can change. */
  #config(factory: string): Promise<Config | undefined> {
    const known = this.#configs.get(factory);
    if (known && Date.now() - known.at < 30_000) return known.config;
    const config = this.#ofr.get<Config>(`/factories/${encodeURIComponent(factory)}/config`).catch(() => undefined);
    this.#configs.set(factory, { at: Date.now(), config });
    return config;
  }

  async #activity(id: string): Promise<Activity[]> {
    let log = this.#logs.get(id);
    if (!log) {
      // Nobody needs more than the last few that were looked at.
      for (const [old, l] of [...this.#logs].slice(0, Math.max(0, this.#logs.size - 19))) {
        l.stop.abort();
        this.#logs.delete(old);
      }
      log = this.#follow(id);
      this.#logs.set(id, log);
    }
    await log.ready;
    return log.events;
  }

  #follow(id: string): Log {
    const stop = new AbortController();
    const events: Activity[] = [];
    let ready = () => {};
    const log: Log = { events, stop, ready: new Promise((r) => (ready = r)) };
    // ofrd sends what happened so far and goes on; a short silence is the end of the first part.
    let quiet = setTimeout(ready, 3_000);
    let told: NodeJS.Timeout | undefined;
    const read = async () => {
      for await (const e of this.#ofr.activity(id, stop.signal)) {
        events.push(e);
        clearTimeout(quiet);
        quiet = setTimeout(ready, 50);
        told ??= setTimeout(() => {
          told = undefined;
          this.#hub.send({ type: "workstream", id });
          void this.refresh();
        }, 250);
      }
    };
    void read()
      .catch(() => {})
      .finally(() => {
        ready();
        // Read from the start again when ofrd is back.
        if (this.#logs.get(id) === log) this.#logs.delete(id);
      });
    return log;
  }

  #project(id: string): Project {
    const project = this.#store.data.projects.find((p) => p.id === id);
    if (!project) throw new Problem("This project does not exist.", 404);
    return project;
  }

  /** The repository of a project, as ofrd names it. */
  repoOf(id: string): { owner: string; name: string } | undefined {
    return this.#repos(this.#project(id))[0];
  }
  #repos(project: Project): { owner: string; name: string }[] {
    const [owner, name] = project.repo?.split("/") ?? [];
    return owner && name ? [{ owner, name }] : [];
  }

  /** What a try is of, and the stages that had. */
  #tryOf(task: Task): { draft: string; config: Config } | undefined {
    for (const draft of this.#store.data.drafts) {
      const found = draft.tries?.find((t) => t.id === task.id);
      if (found) return { draft: draft.id, config: found.config };
    }
    return undefined;
  }
  /** A try belongs to its draft, also when it works on the repository of a project. */
  #view(task: Task): Workstream {
    if (!task.try) return toWorkstream(task, this.#projectOf(task));
    const draft = this.#tryOf(task)?.draft;
    return { ...toWorkstream(task, null), ...(draft && { draft }) };
  }
  async #tried(id: string): Promise<NonNullable<WorkstreamDetail["tried"]>> {
    const path = `/tasks/${encodeURIComponent(id)}`;
    const [scores, pulls] = await Promise.all([this.#ofr.get<Score[]>(`${path}/scores`), this.#ofr.get<SealedPull[]>(`${path}/pull-requests`)]);
    return {
      scores: scores.map((s) => ({
        scorer: s.scorer,
        state: ({ pending: "working", done: "done", error: "failed" } as const)[s.status],
        label: s.label ?? "",
        ...(s.passed !== undefined && { passed: s.passed }),
        why: s.reasoning ?? s.error ?? "",
      })),
      pulls: pulls.map((p) => ({ repo: p.repository, number: p.number, title: p.title, body: p.body, state: p.state.toLowerCase() as PretendPull["state"], branch: p.branch, base: p.base, diff: readDiff(p.diff) })),
    };
  }

  /** The project that started it, or else the first with one of its repositories. */
  #projectOf(task: Task): string | null {
    const { projects } = this.#store.data;
    const label = task.labels?.[LABEL];
    if (label && projects.some((p) => p.id === label)) return label;
    const repos = new Set(task.repos?.map((r) => `${r.owner}/${r.name}`.toLowerCase()));
    return projects.find((p) => p.repo && repos.has(p.repo.toLowerCase()))?.id ?? null;
  }
}

const me = () => userInfo().username;
