import { expect, test } from "vitest";
import { githubPlace } from "../shared/github.ts";
import { fromCron, scheduleSays, toCron, weeklySays } from "../shared/schedule.ts";
import { describe as page, toArrival, toFactoryStages } from "./factories.ts";
import type { Config } from "./ofr.ts";

const worker = { workerRole: "custom", harness: { type: "claude-code", model: "claude-opus-5-5" }, runner: { name: "general" }, skills: [{ name: "draw-lines" }] };
const config: Config = {
  manifest: {
    blueprint: {
      worker: "lead",
      start: { to: "draw" },
      stages: {
        draw: { worker: "artist", to: "review" },
        review: {
          worker: "artist",
          gates: { ok: { prompt: "Print it?" } },
          to: [{ stage: "draw", when: "It is wrong. " }, { stage: "reply" }],
        },
        reply: { worker: "lead", to: "end" },
        improve: { worker: "artist", to: { stage: "review" } },
      },
    },
    networkPolicy: { allowedHosts: ["a.example", "b.example"], deniedHosts: ["b.example"] },
  },
  resolved: { stages: { reply: { stage: { execution: "inline" } } }, workers: { artist: worker, lead: { ...worker, workerRole: "foreman", skills: [] } } },
};

test("a factory's stages, with those that ordinary work never reaches at the end", () => {
  expect(toFactoryStages(config)).toEqual([
    { id: "draw", name: "draw", worker: "artist", asks: [], next: [{ to: "review" }], apart: false },
    { id: "review", name: "review", worker: "artist", asks: ["Print it?"], next: [{ to: "draw", when: "It is wrong." }, { to: "the foreman's reply" }], apart: false },
    { id: "improve", name: "improve", worker: "artist", asks: [], next: [{ to: "review" }], apart: true },
  ]);
});

test("a factory's workers and needs", () => {
  const login = (name: string, set: boolean) => ({ name, set, role: "harnessLogin" as const });
  const view = { name: "books", path: "/books", workers: ["artist", "lead"] };
  const found = page(view, config, [{ name: "KEY", set: false, role: "declared" }, login("A", false), login("B", true)]);
  expect(found.workers.map((w) => [w.name, w.harness, w.stages])).toEqual([
    ["lead", "Claude Code", []],
    ["artist", "Claude Code", ["draw", "review", "improve"]],
  ]);
  expect(found.secrets).toEqual([{ name: "KEY", state: "missing" }, { name: "B", state: "set" }]);
  expect(found.network).toEqual({ reach: "listed", hosts: ["a.example"] });
  expect(page(view, config, [login("A", false), login("B", false)]).secrets).toEqual([{ name: "A", state: "missing" }]);
});

test("schedules in the reader's time", () => {
  const says = (cron: string, next?: string) => scheduleSays(cron, next, "en-US", "Asia/Kolkata").replace(/\s/g, " ");
  expect(says("30 4 * * 1", "2026-12-28T04:30:00Z")).toBe("Every Monday, 10:00 AM");
  // Late on Sunday in UTC is Monday in India.
  expect(says("0 20 * * 0", "2026-12-27T20:00:00Z")).toBe("Every Monday, 1:30 AM");
  expect(says("0 1 * * *", "2026-12-25T01:00:00Z")).toBe("Every day, 6:30 AM");
  expect(says("*/5 * * * *", "2026-12-25T01:00:00Z")).toBe("Schedule */5 * * * *, in UTC");
});

test("places on GitHub", () => {
  expect(githubPlace(" some-one/factories/maps@next ")).toEqual({ repo: "some-one/factories", folder: "maps", branch: "next" });
  expect(githubPlace("some-one/maps")).toEqual({ repo: "some-one/maps" });
  expect(githubPlace("https://github.com/some-one/maps.git")).toEqual({ repo: "some-one/maps" });
  expect(githubPlace("https://github.com/some-one/factories/tree/main/a/maps?tab=readme")).toEqual({ repo: "some-one/factories", folder: "a/maps", branch: "main" });
  expect(githubPlace("github.com/some-one/factories/blob/main/maps/factory.yaml")).toEqual({ repo: "some-one/factories", folder: "maps", branch: "main" });
});

test("what arrived", () => {
  const d = { id: "1", source: "forges/github", receivedAt: "2026-12-24T01:00:00Z", outcome: "accepted" as const, event: "issue_labeled" };
  expect(toArrival(d)).toMatchObject({ from: "GitHub", event: "issue labeled", result: "Nothing listens for this", started: [] });
  expect(toArrival({ ...d, started: [{ automation: "a", task: "t" }] })).toMatchObject({ result: "Started work", started: ["t"] });
});

test("a day and time of the reader, there and back", () => {
  const india = 330;
  expect(toCron({ days: [5], time: "16:00" }, india)).toBe("30 10 * * 5");
  // Early morning in India is the day before in UTC.
  expect(toCron({ days: [0], time: "02:00" }, india)).toBe("30 20 * * 6");
  expect(toCron({ days: [], time: "09:00" }, -480)).toBe("0 17 * * *");
  expect(toCron({ days: [1, 2, 3, 4, 5], time: "02:00" }, india)).toBe("30 20 * * 0,1,2,3,4");
  for (const offset of [330, -480, 0, 845])
    for (const days of [[], [0], [6], [1, 2, 3, 4, 5], [1, 3]])
      for (const time of ["00:10", "12:00", "23:50"]) expect(fromCron(toCron({ days, time }, offset), offset)).toEqual({ days, time });
  expect(fromCron("0 9 * * 7", 0)).toEqual({ days: [0], time: "09:00" });
  for (const other of ["*/5 * * * *", "0 9 1 * *", "@daily", "0 9 * * MON"]) expect(fromCron(other, 0)).toBeNull();
  expect(weeklySays({ days: [1, 3], time: "09:05" }, "en-US").replace(/\s/g, " ")).toBe("Mondays, Wednesdays, 9:05 AM");
});
