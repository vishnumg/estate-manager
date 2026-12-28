import { userInfo } from "node:os";
import type { ListCount, ListedTask, Project, TaskList, TaskListChange } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import { type Ofr, tooOld } from "./ofr.ts";

type Repo = { owner: string; name: string; codeForge?: string };
type Entry = Omit<ListedTask, "text" | "waitsFor" | "work" | "pullRequests" | "spentUsd"> & {
  text?: string;
  waitsFor?: number[];
  tasks?: string[];
  pullRequests?: string[];
  costUsd?: number;
};
type Plan = { id: string; task: string; text: string; approvedAt: string; limitUsd?: number; spentUsd: number };
type View = { paused: boolean; entries: Entry[]; plans: Plan[] };
type Summary = Omit<ListCount, "project"> & { repo: Repo };

export const toTaskList = ({ paused, entries, plans }: View): TaskList => ({
  paused,
  tasks: entries.map(({ tasks, costUsd, ...e }) => ({
    ...e,
    text: e.text ?? "",
    waitsFor: e.waitsFor ?? [],
    work: tasks ?? [],
    pullRequests: e.pullRequests ?? [],
    ...(costUsd !== undefined && { spentUsd: costUsd }),
  })),
  plans: plans.map(({ id, task, text, limitUsd, spentUsd }) => ({ id, work: task, text, spentUsd, ...(limitUsd !== undefined && { limitUsd }) })),
});

/** The lists of the app's projects, in counts. Two projects can share a repository, and so its list. */
export const toCounts = (lists: Summary[], projects: Project[]): ListCount[] =>
  lists
    .filter(({ repo }) => !repo.codeForge || repo.codeForge === "github")
    .flatMap(({ repo, paused, suggested, todo, working, stuck, done, changedAt }) =>
      projects
        .filter((p) => p.repo?.toLowerCase() === `${repo.owner}/${repo.name}`.toLowerCase())
        .map((p) => ({ project: p.id, paused, suggested, todo, working, stuck, done, changedAt })),
    );

/** An older ofrd has no lists, and does everything else all the same. */
export const readCounts = (ofr: Ofr, projects: Project[]): Promise<ListCount[]> =>
  ofr.get<Summary[]>("/lists").then(
    (lists) => toCounts(lists, projects),
    (error) => {
      if (error instanceof Problem && error.status === 404) return [];
      throw error;
    },
  );

/** What is to do in a project's repository. ofrd keeps it, and starts one task after another. */
export class TaskLists {
  readonly #ofr: Ofr;
  readonly #repoOf: (project: string) => { owner: string; name: string } | undefined;

  constructor(ofr: Ofr, repoOf: (project: string) => { owner: string; name: string } | undefined) {
    this.#ofr = ofr;
    this.#repoOf = repoOf;
  }

  async read(project: string): Promise<TaskList> {
    return toTaskList(await this.#ofr.get<View>(this.#path(project)).catch(tooOld));
  }

  async pause(project: string, paused: boolean): Promise<void> {
    await this.#ofr.patch(this.#path(project), { paused }).catch(tooOld);
  }

  async add(project: string, task: { title: string; text: string; factory: string; waitsFor: number[] }): Promise<void> {
    await this.#ofr.post(`${this.#path(project)}/entries`, { ...task, by: userInfo().username }).catch(tooOld);
  }

  async change(project: string, number: number, change: TaskListChange): Promise<void> {
    await this.#ofr.patch(`${this.#path(project)}/entries/${number}`, change).catch(tooOld);
  }

  async limit(project: string, plan: string, limitUsd: number | null): Promise<void> {
    await this.#ofr.patch(`${this.#path(project)}/plans/${encodeURIComponent(plan)}`, { limitUsd }).catch(tooOld);
  }

  #path(project: string): string {
    const repo = this.#repoOf(project);
    if (!repo) throw new Problem("A task list belongs to a repository, and this project is not on GitHub.");
    return `/lists/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  }
}
