import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startModel } from "../e2e/model.ts";
import { claudeEnv, findClaude } from "./claude.ts";
import { Hub } from "./hub.ts";
import { openStore, type Store } from "./store.ts";
import { Threads } from "./threads.ts";

// The real Claude Code, with a stand-in for the model behind it.
const config = mkdtempSync(join(tmpdir(), "oi-claude-"));
let model: Awaited<ReturnType<typeof startModel>>;
const all: Threads[] = [];

beforeAll(async () => {
  model = await startModel();
  process.env.CLAUDE_CONFIG_DIR = config;
});
afterAll(async () => {
  await Promise.all(all.map((t) => t.close()));
  model.server.close();
});

const claude = findClaude();
const env = () => ({
  ...claudeEnv(),
  HOME: config,
  CLAUDE_CONFIG_DIR: config,
  ANTHROPIC_BASE_URL: model.url,
  ANTHROPIC_API_KEY: "sk-ant-stand-in",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  NO_PROXY: "127.0.0.1",
});

function setUp(): { store: Store; threads: Threads; folder: string } {
  const folder = mkdtempSync(join(tmpdir(), "oi-project-"));
  const store = openStore(mkdtempSync(join(tmpdir(), "oi-state-")));
  store.update((d) => d.projects.push({ id: "p", name: "p", folder, repo: null }));
  return { store, folder, threads: make(store) };
}
function make(store: Store): Threads {
  const threads = new Threads(store, new Hub(), () => {}, { claude: () => claude, env });
  all.push(threads);
  return threads;
}
const until = (threads: Threads, id: string, state: string) =>
  vi.waitFor(async () => expect((await threads.detail(id)).thread.state).toBe(state), { timeout: 25_000, interval: 50 });
const texts = async (threads: Threads, id: string) =>
  (await threads.detail(id)).feed.map((i) => (i.kind === "tool" ? `${i.name} ${i.target}: ${i.state}` : `${i.kind}: ${i.text}`));

test.concurrent("answers, and goes on after the app was restarted", { timeout: 60_000 }, async () => {
  const { store, threads } = setUp();
  const { id, title } = await threads.start("p", "hello", "default", "");
  expect(title).toBe("hello");
  await until(threads, id, "done");
  const first = ["me: hello", "text: You said **hello**. That is message 1."];
  expect(await texts(threads, id)).toEqual(first);
  await threads.close();

  const again = make(store);
  expect(await texts(again, id)).toEqual(first);
  await again.send(id, "more");
  await until(again, id, "done");
  expect(await texts(again, id)).toEqual([...first, "me: more", "text: You said **more**. That is message 2."]);
});

test.concurrent("asks before a command, and runs it once", { timeout: 60_000 }, async () => {
  const { threads, folder } = setUp();
  const { id } = await threads.start("p", "run: touch made && echo made it", "default", "");
  await until(threads, id, "asks");
  const { asks } = await threads.detail(id);
  expect(asks).toMatchObject([{ kind: "tool", title: "Run touch made && echo made it" }]);
  expect(existsSync(join(folder, "made"))).toBe(false);
  await expect(threads.send(id, "hurry")).rejects.toThrow("Answer the question first");

  const ask = asks[0]?.id ?? "";
  const both = await Promise.allSettled([threads.answer(id, ask, { allow: true }), threads.answer(id, ask, { allow: true })]);
  expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  await until(threads, id, "done");
  expect(existsSync(join(folder, "made"))).toBe(true);
  expect(await texts(threads, id)).toContain("text: It answered: made it");
});

test.concurrent("a refused command does not run, and Claude hears why", { timeout: 60_000 }, async () => {
  const { threads, folder } = setUp();
  const { id } = await threads.start("p", "run: touch made", "default", "");
  await until(threads, id, "asks");
  await threads.answer(id, (await threads.detail(id)).asks[0]?.id ?? "", { allow: false, message: "Not now" });
  await until(threads, id, "done");
  expect(existsSync(join(folder, "made"))).toBe(false);
  expect((await texts(threads, id)).at(-1)).toContain("It was refused: Not now");
});

test.concurrent("passes on answers to Claude's questions", { timeout: 60_000 }, async () => {
  const { threads } = setUp();
  const { id } = await threads.start("p", "ask", "default", "");
  await until(threads, id, "asks");
  const { asks } = await threads.detail(id);
  expect(asks[0]).toMatchObject({ kind: "questions", questions: [{ question: "Which color?", many: false }] });
  await threads.answer(id, asks[0]?.id ?? "", { allow: true, answers: { "Which color?": "Blue" } });
  await until(threads, id, "done");
  expect((await texts(threads, id)).at(-1)).toMatch(/It answered: .*Blue/);
});

test.concurrent("Edit freely writes without asking, and shows the lines", { timeout: 60_000 }, async () => {
  const { threads, folder } = setUp();
  const { id } = await threads.start("p", `write: ${folder}/a.txt`, "acceptEdits", "");
  await until(threads, id, "done");
  expect((await threads.detail(id)).feed[1]).toMatchObject({
    name: "Write", target: "a.txt", state: "done", diff: [{ sign: "+", text: "one" }, { sign: "+", text: "two" }],
  });
});

test.concurrent("a plan waits for approval, then the thread asks before edits", { timeout: 60_000 }, async () => {
  const { threads } = setUp();
  const { id } = await threads.start("p", "plan", "plan", "");
  await until(threads, id, "asks");
  const { asks } = await threads.detail(id);
  expect(asks[0]).toMatchObject({ kind: "plan", plan: expect.stringContaining("Add a page") });
  await threads.answer(id, asks[0]?.id ?? "", { allow: true });
  await until(threads, id, "done");
  expect((await threads.detail(id)).thread.mode).toBe("default");
  expect((await texts(threads, id)).slice(0, 3)).toEqual(["me: plan", "text: # The plan\n\n1. Add a page", "note: Plan approved"]);
});

test.concurrent("Stop ends the turn, and the thread can go on", { timeout: 60_000 }, async () => {
  const { threads } = setUp();
  const { id } = await threads.start("p", "slow", "default", "");
  await vi.waitFor(async () => expect((await texts(threads, id)).join()).toContain("Slowly one"), { timeout: 25_000 });
  await threads.stop(id);
  await until(threads, id, "stopped");
  expect((await texts(threads, id)).join()).not.toContain("twelve");
  await threads.send(id, "go on");
  await until(threads, id, "done");
  expect((await texts(threads, id)).at(-1)).toContain("You said **go on**");
});

test("says so when the folder is gone or Claude Code is missing", async () => {
  const { store, threads } = setUp();
  store.update((d) => d.projects.push({ id: "gone", name: "gone", folder: "/no/such/folder", repo: null }));
  await expect(threads.start("gone", "hi", "default", "")).rejects.toThrow("no longer there");
  const none = new Threads(store, new Hub(), () => {}, { claude: () => null });
  await expect(none.start("p", "hi", "default", "")).rejects.toThrow("not installed");
  expect(store.data.threads).toEqual([]);
});

test("a thread that was busy when the app ended is shown as stopped", () => {
  const { store } = setUp();
  store.update((d) => d.threads.push({ id: "t", project: "p", title: "x", mode: "default", model: "", state: "asks", waits: "Run x", updatedAt: "" }));
  make(store);
  expect(store.data.threads[0]).toMatchObject({ state: "stopped", waits: undefined });
});

test("knows the models of the sign-in before any thread", { timeout: 30_000 }, async () => {
  const { threads } = setUp();
  expect((await threads.models())[0]).toMatchObject({ value: expect.any(String), name: expect.any(String) });
});
