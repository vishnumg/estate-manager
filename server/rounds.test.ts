import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { NewTestTask } from "../shared/types.ts";
import type { Ofr } from "./ofr.ts";
import { type OfrRound, readDiff, Rounds, tally, toRound } from "./rounds.ts";
import { foldersIn, makeFolders, readTests, removeTest, writeTest } from "./test-tasks.ts";

const temp = () => mkdtempSync(join(tmpdir(), "rounds-"));
const stars: NewTestTask = { title: "Three stars", request: "Draw stars.\nThree.", good: "Three stars", answer: "", hidden: false, repos: [`github.com:ann/sky@${"a".repeat(40)}`] };

test("test tasks are written as ofr reads them, and changed in place", () => {
  const at = makeFolders(temp());
  expect(readTests(at)).toEqual({ tasks: [] });
  expect(writeTest(at.visible, stars)).toBe("tests/three-stars");
  expect(writeTest(at.visible, stars)).toBe("tests/three-stars-2");
  writeTest(at.hidden, { ...stars, title: "Moon", hidden: true });
  expect(readFileSync(join(at.visible, "benchmarks/tests/suite.yaml"), "utf8")).toBe("name: Tests\nscopeMode: task\ntasks: [three-stars, three-stars-2]\n");
  expect(readTests(at).tasks.map((t) => [t.id, t.hidden])).toEqual([
    ["tests/three-stars", false],
    ["tests/three-stars-2", false],
    ["tests/moon", true],
  ]);
  removeTest(at.visible, "tests/three-stars-2");

  // What a person wrote and the app does not show, stays.
  const file = join(at.visible, "benchmarks/tests/tasks/three-stars.yaml");
  writeFileSync(file, `${readFileSync(file, "utf8")}x-check: |\n  test -s star.svg\n`);
  writeTest(at.visible, { ...stars, request: "Draw four.", answer: "yes" }, "tests/three-stars");
  expect(readFileSync(file, "utf8")).toContain("x-check: |\n  test -s star.svg\n");
  const [changed] = readTests(at).tasks;
  expect(changed).toMatchObject({ request: "Draw four.", answer: "yes", repos: stars.repos });
  expect(() => writeTest(at.visible, stars, "../../x/y")).toThrow("There is no such test task");
  expect(() => foldersIn(at.visible)).toThrow("needs a folder visible");
});

const run = (name: string, changed: boolean, passed?: boolean, hidden = false) => ({ name, changed, hidden, ...(passed !== undefined && { passed }) });
const ofr: OfrRound = {
  task: "t9",
  factory: "maps",
  state: "SUCCEEDED",
  startedAt: "2026-01-01T00:00:00Z",
  spentUsd: 3,
  pullRequest: "https://github.com/ann/maps/pull/7",
  comparison: {
    id: "c",
    commit: "b".repeat(40),
    state: "SUCCEEDED",
    runs: [run("s/a", false, false), run("s/a", true, true), run("s/b", false, true, true), run("s/b", true, true, true)],
    result: { runsPerTask: 1, current: { costUsd: 2 }, changed: { costUsd: 1 }, visible: { "s/a": { current: { passes: 0, runs: 1, averageCostUsd: 1, averageSeconds: 60 }, changed: { passes: 1, runs: 1, averageCostUsd: 0.5, averageSeconds: 30 } } } },
  },
};
const pull = { title: "Look twice", body: "Because.", state: "OPEN", headRefOid: "b".repeat(40) };

test("what a round came to", () => {
  expect(tally(ofr.comparison?.runs ?? [])).toEqual({ current: { passes: 1, runs: 2 }, changed: { passes: 2, runs: 2 } });
  const state = (r: Partial<OfrRound>, p?: typeof pull) => toRound({ ...ofr, ...r }, 1, p).state;
  expect(state({}, pull)).toBe("waits");
  expect(state({}, { ...pull, state: "MERGED" })).toBe("adopted");
  expect(state({}, { ...pull, state: "CLOSED" })).toBe("dropped");
  const { pullRequest: _, comparison, ...bare } = ofr;
  expect(toRound(bare, 1).state).toBe("nothing");
  expect(toRound({ ...bare, state: "FAILED" }, 1).state).toBe("failed");
  expect(state({ state: "BLOCKED" })).toBe("asks");
  if (!comparison) throw new Error();
  const half = { ...comparison, state: "INPROGRESS" as const, runs: [run("s/a", false, true), run("s/a", true)] };
  delete (half as OfrRound["comparison"] & object).result;
  expect(toRound({ ...ofr, state: "INPROGRESS", comparison: half }, 1)).toMatchObject({ state: "comparing", progress: { done: 1, all: 2 } });
});

test("a diff by file", () => {
  expect(readDiff("diff --git a/x.md b/x.md\nindex 1..2\n--- a/x.md\n+++ b/x.md\n@@ -1 +1 @@\n-- old\n+new\n same\n@@ -9 +9 @@\n+more\n")).toEqual([
    { path: "x.md", lines: [{ sign: "-", text: "- old" }, { sign: "+", text: "new" }, { sign: " ", text: "same" }, { sign: " ", text: "…" }, { sign: "+", text: "more" }] },
  ]);
});

function world(repo = "ann/maps", round = ofr, talk = "reply") {
  const path = temp();
  mkdirSync(join(path, "workers/improver"), { recursive: true });
  writeFileSync(join(path, "factory.yaml"), "name: maps\nblueprint:\n  stages:\n    improve: {worker: improver, to: end}\n");
  writeFileSync(join(path, "workers/improver/worker.md"), "---\nx-comparisons: run\n---\nImprove.\n");
  let settings: Record<string, unknown> = { roundLimitUsd: 25 };
  const calls: string[] = [];
  const api = {
    get: async (at: string) => {
      if (at.endsWith("/settings")) return settings;
      if (at.endsWith("/rounds")) return [round];
      if (at.startsWith("/rounds/")) return round;
      if (at.includes("/scores")) return [];
      if (at === "/tasks/t9") return { questions: [{ kind: talk }] };
      if (at.startsWith("/tasks?")) return [{ id: "t10", target: { stage: "improve" } }, { id: "t9", target: { stage: "improve" } }];
      return { name: "maps", path, workers: [], github: { repo, branch: "main" } };
    },
    patch: async (_: string, change: object) => void (settings = { ...settings, ...change }),
    post: async (at: string, body: object) => (calls.push(`${at} ${JSON.stringify(body)}`), { id: "new" }),
  } as unknown as Ofr;
  const gh = async (_: string, args: string[]) => {
    calls.push(args.join(" "));
    if (args[1] === "merge" && args[3] === "--squash") return { code: 1, out: "", err: "Squash merges are not allowed on this repository." };
    return { code: 0, err: "", out: args[1] === "view" ? JSON.stringify(pull) : "" };
  };
  return { calls, rounds: new Rounds(api, join(path, "own-tests"), gh), settings: () => settings };
}

test("the page of a factory's quality, and the first test task", async () => {
  const { rounds, settings, calls } = world();
  expect(await rounds.quality("maps")).toMatchObject({ improves: { stage: "improve" }, canRun: true, roundLimitUsd: 25, tests: [], starting: "t10", rounds: [{ number: 1, title: "Look twice", state: "waits" }] });
  await rounds.saveTest("maps", stars);
  expect(settings()).toMatchObject({ visibleTests: expect.stringMatching(/own-tests\/maps\/visible$/), hiddenTests: expect.stringMatching(/hidden$/) });
  // Hiding one moves it.
  await rounds.saveTest("maps", { ...stars, hidden: true }, { id: "tests/three-stars", hidden: false });
  expect((await rounds.quality("maps")).tests).toMatchObject([{ id: "tests/three-stars", hidden: true }]);
  await rounds.start("maps", "key-12345");
  expect(calls.at(-1)).toContain('"stage":"improve"');
});

test("adopting merges what was looked at, in the way the repository allows", async () => {
  const { rounds, calls } = world();
  const page = await rounds.round("t9");
  expect(page).toMatchObject({ why: "Because.", canDecide: { head: pull.headRefOid, isCompared: true }, cost: { current: { usd: 1, seconds: 60 }, changed: { usd: 0.5, seconds: 30 } } });
  await rounds.adopt("t9", pull.headRefOid);
  expect(calls.slice(-3)).toEqual([`pr merge ${ofr.pullRequest} --merge --match-head-commit ${pull.headRefOid}`, "/factories/maps/update undefined", "/tasks/t9/end undefined"]);
  await rounds.drop("t9", "too dear");
  expect(calls.at(-2)).toBe(`pr close ${ofr.pullRequest} --comment Dropped: too dear`);
});

test("a pull request elsewhere is never merged or closed", async () => {
  const { rounds, calls } = world("ann/other");
  expect((await rounds.round("t9")).canDecide).toBeUndefined();
  await expect(rounds.adopt("t9", pull.headRefOid)).rejects.toThrow("not in the factory's own repository");
  await expect(rounds.drop("t9", "")).rejects.toThrow("not in the factory's own repository");
  expect(calls.some((c) => /pr (merge|close)/.test(c))).toBe(false);
});

test("a round is over when only its foreman would listen on", async () => {
  const waiting = { ...ofr, state: "BLOCKED" as const };
  expect((await world("ann/maps", waiting).rounds.round("t9")).state).toBe("waits");
  expect((await world("ann/maps", waiting, "gate").rounds.round("t9")).state).toBe("asks");
});
