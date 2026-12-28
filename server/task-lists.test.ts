import { expect, test } from "vitest";
import type { Project } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import { Ofr } from "./ofr.ts";
import { readCounts, TaskLists, toCounts, toTaskList } from "./task-lists.ts";

const project = (id: string, repo: string | null): Project => ({ id, name: id, folder: `/${id}`, repo });
const summary = (owner: string, name: string, codeForge?: string) => ({
  repo: { owner, name, ...(codeForge && { codeForge }) },
  method: "kanban",
  paused: false,
  suggested: 1,
  todo: 2,
  working: 1,
  stuck: 0,
  done: 3,
  changedAt: "2026-12-28T01:00:00Z",
});
/** An ofrd that answers with this, and keeps what it was asked. */
function ofrd(answer: () => unknown) {
  const asked: unknown[] = [];
  const of = new Ofr("/nowhere");
  for (const method of ["get", "post", "patch"] as const)
    Object.assign(of, { [method]: async (path: string, body?: unknown) => (asked.push(body === undefined ? [method, path] : [method, path, body]), answer()) });
  return { of, asked };
}

test("a list as the page shows it", () => {
  const at = "2026-12-28T01:00:00Z";
  expect(
    toTaskList({
      paused: true,
      entries: [
        { number: 1, title: "Sound", status: "done", factory: "software", tasks: ["t1"], pullRequests: ["https://github.com/a/b/pull/1"], costUsd: 1.5, plan: "p", addedAt: at, finishedAt: at },
        { number: 2, title: "Mute", text: "It is quiet.", status: "todo", factory: "software", waitsFor: [1], reason: "the list is paused", addedAt: at },
      ],
      plans: [{ id: "p", task: "t0", text: "Both.", approvedAt: at, limitUsd: 20, spentUsd: 1.5 }],
    }),
  ).toEqual({
    paused: true,
    tasks: [
      { number: 1, title: "Sound", text: "", status: "done", factory: "software", waitsFor: [], work: ["t1"], pullRequests: ["https://github.com/a/b/pull/1"], spentUsd: 1.5, plan: "p", addedAt: at, finishedAt: at },
      { number: 2, title: "Mute", text: "It is quiet.", status: "todo", factory: "software", waitsFor: [1], work: [], pullRequests: [], reason: "the list is paused", addedAt: at },
    ],
    plans: [{ id: "p", work: "t0", text: "Both.", limitUsd: 20, spentUsd: 1.5 }],
  });
});

test("counts belong to the projects with that repository on GitHub", () => {
  const projects = [project("a", "Ann/Atlas"), project("again", "ann/atlas"), project("other", "ann/other"), project("plain", null)];
  const counts = toCounts([summary("ann", "atlas", "github"), summary("ann", "other", "gitlab"), summary("bob", "atlas")], projects);
  expect(counts.map((c) => c.project)).toEqual(["a", "again"]);
  expect(counts[0]).toMatchObject({ suggested: 1, todo: 2, working: 1, done: 3 });
});

test("an older ofrd has no lists, and one that is off is not one without lists", async () => {
  const says = (status: 404 | 502) => ofrd(() => { throw new Problem(`Open Factory Runtime answered ${status}.`, status); });
  expect(await readCounts(says(404).of, [])).toEqual([]);
  await expect(readCounts(says(502).of, [])).rejects.toThrow("502");
  await expect(new TaskLists(says(404).of, () => ({ owner: "ann", name: "atlas" })).read("a")).rejects.toThrow("older than this app");
});

test("changes go to the list of the project's repository", async () => {
  const { of, asked } = ofrd(() => ({ paused: false, entries: [], plans: [] }));
  const lists = new TaskLists(of, (id) => (id === "a" ? { owner: "ann", name: "atlas" } : undefined));
  await lists.pause("a", true);
  await lists.add("a", { title: "Sound", text: "", factory: "software", waitsFor: [1] });
  await lists.change("a", 2, { before: null });
  await lists.limit("a", "p", null);
  expect(asked).toEqual([
    ["patch", "/lists/ann/atlas", { paused: true }],
    ["post", "/lists/ann/atlas/entries", { title: "Sound", text: "", factory: "software", waitsFor: [1], by: expect.any(String) }],
    ["patch", "/lists/ann/atlas/entries/2", { before: null }],
    ["patch", "/lists/ann/atlas/plans/p", { limitUsd: null }],
  ]);
  await expect(lists.read("plain")).rejects.toThrow("not on GitHub");
});
