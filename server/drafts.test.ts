import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { bring, inside, snapshot } from "./draft-files.ts";
import { changeDraft, readDraft, slug } from "./draft-spec.ts";
import { triedKeys } from "./drafts.ts";
import { templateFiles, writeFiles } from "./template.ts";

const temp = () => mkdtempSync(join(tmpdir(), "draft-"));
function draft(improves = true): string {
  const folder = temp();
  writeFiles(folder, templateFiles("notes", improves ? { owner: "ann", repo: "factories", folder: "notes" } : undefined));
  return folder;
}
const factory = (folder: string) => readFileSync(join(folder, "factory.yaml"), "utf8");
const stage = (folder: string, id: string) => readDraft(folder).stages.find((s) => s.id === id);

test("a new factory with a repository can improve itself, and another cannot", () => {
  expect(readDraft(draft()).improves).toEqual({ stage: "improve", start: "weekly-improvement" });
  const alone = draft(false);
  expect(readDraft(alone).improves).toBeNull();
  for (const [, text] of templateFiles("notes")) expect(text).not.toMatch(/#(if|else|end)|\{\{|improve/);
  expect(readDraft(alone).stages.map((s) => s.id)).toEqual(["make", "review", "reply"]);
});

test("a draft shows as stages, workers and starts", () => {
  const d = readDraft(draft());
  expect(d.unread).toBeUndefined();
  expect(d.stages.map((s) => [s.id, s.worker, s.inline, s.apart])).toEqual([
    ["make", "maker", false, false],
    ["review", "reviewer", false, false],
    ["reply", "foreman", true, false],
    ["improve", "improver", false, true],
  ]);
  expect(d.stages.at(-1)?.instructions).toContain("Run one improvement round");
  expect(d.workers[0]).toMatchObject({ name: "foreman", foreman: true, secrets: [], stages: ["reply"] });
  expect(d.starts).toEqual([expect.objectContaining({ name: "weekly-improvement", on: false, stage: "improve", cron: "30 4 * * 1" })]);
  expect(d.defaults).toEqual({ model: "claude-opus-5-6", effort: "", secrets: ["GITHUB_TOKEN"] });
});

test("a stage changes, and the comments around it stay", () => {
  const f = draft();
  changeDraft(f, { kind: "stage", stage: "make", instructions: "Write the notes.\nGroup them.", worker: "reviewer" });
  expect(stage(f, "make")).toMatchObject({ instructions: "Write the notes.\nGroup them.", worker: "reviewer", next: [{ to: "review", when: "" }] });
  expect(factory(f)).toContain("# How work moves. The foreman takes the request");
  // Nothing but the two lines differs, also where text is folded over several lines.
  const first = templateFiles("notes", { owner: "ann", repo: "factories", folder: "notes" }).get("factory.yaml")?.split("\n") ?? [];
  expect(first.filter((line) => !factory(f).split("\n").includes(line))).toEqual(["      worker: maker", "      prompt: Do what the request asks. When findings came back, fix each of them."]);
  // A prompt that is a file stays one.
  changeDraft(f, { kind: "stage", stage: "improve", instructions: "Try one idea." });
  expect(readFileSync(join(f, "stages/improve.md"), "utf8")).toBe("Try one idea.\n");
});

test("a stage can ask first, and needs a way out for each answer", () => {
  const f = draft();
  changeDraft(f, { kind: "stage", stage: "make", ask: "Is this right?" });
  expect(stage(f, "make")).toMatchObject({
    ask: "Is this right?",
    next: [
      { to: "review", when: "The person approved." },
      { to: "make", when: "The person asked for changes." },
    ],
  });
  changeDraft(f, { kind: "stage", stage: "make", ask: null, next: [{ to: "review", when: "" }] });
  expect(stage(f, "make")).toMatchObject({ next: [{ to: "review", when: "" }] });
  expect(factory(f)).not.toContain("gates");
  const two = [{ to: "review", when: "" }, { to: "reply", when: "It is small." }];
  expect(() => changeDraft(f, { kind: "stage", stage: "make", next: two })).toThrow("say for each when");
});

test("a new stage comes between, and ways back still lead where they led", () => {
  const f = draft();
  changeDraft(f, { kind: "add-stage", name: "Check facts", worker: "reviewer", instructions: "Check them.", before: "review" });
  expect(stage(f, "make")?.next).toEqual([{ to: "check-facts", when: "" }]);
  expect(stage(f, "check-facts")?.next).toEqual([{ to: "review", when: "" }]);
  changeDraft(f, { kind: "add-stage", name: "collect", worker: "maker", instructions: "Collect.", before: "make" });
  expect(readDraft(f).stages[0]?.id).toBe("collect");
  expect(stage(f, "review")?.next.map((n) => n.to)).toEqual(["reply", "make", "reply"]);
  expect(() => changeDraft(f, { kind: "add-stage", name: "Make", worker: "maker", instructions: "", before: "make" })).toThrow("already a stage");
});

test("without a stage, work goes on to what came after it", () => {
  const f = draft(false);
  changeDraft(f, { kind: "remove-stage", stage: "review" });
  expect(stage(f, "make")?.next).toEqual([{ to: "reply", when: "" }]);
  changeDraft(f, { kind: "remove-stage", stage: "make" });
  expect(factory(f)).toMatch(/start:\n\s+to: reply/);
  expect(() => changeDraft(f, { kind: "remove-stage", stage: "reply" })).toThrow("only stage");
  expect(() => changeDraft(draft(), { kind: "remove-stage", stage: "improve" })).toThrow("Weekly improvement round starts with this stage");
});

test("a worker's instructions, model, effort and secrets change", () => {
  const f = draft();
  changeDraft(f, { kind: "worker", worker: "reviewer", instructions: "Be strict.", model: "claude-haiku-5-5", effort: "high", secrets: ["LINEAR_API_KEY"] });
  const worker = () => readDraft(f).workers.find((w) => w.name === "reviewer");
  expect(worker()).toMatchObject({ instructions: "Be strict.", model: "claude-haiku-5-5", effort: "high", secrets: ["LINEAR_API_KEY"] });
  expect(factory(f)).toMatch(/^secrets: \[GITHUB_TOKEN, LINEAR_API_KEY\]$/m);
  expect(readFileSync(join(f, "workers/reviewer/worker.md"), "utf8")).toContain("# This lets it read the stored comparisons");
  changeDraft(f, { kind: "worker", worker: "reviewer", model: "", effort: "", secrets: null });
  expect(worker()).toMatchObject({ model: "", effort: "", secrets: null });
  expect(readFileSync(join(f, "workers/reviewer/worker.md"), "utf8")).not.toContain("harness");
  // The short form of a model cannot stand beside an effort.
  writeFileSync(join(f, "workers/maker/worker.md"), "---\nmodel: claude-sonnet-5-6\n---\nMake it.\n");
  changeDraft(f, { kind: "worker", worker: "maker", effort: "low" });
  expect(readFileSync(join(f, "workers/maker/worker.md"), "utf8")).toBe("---\nharness:\n  model: claude-sonnet-5-6\n  reasoningLevel: low\n---\nMake it.\n");
});

test("workers and starts come and go", () => {
  const f = draft();
  changeDraft(f, { kind: "add-worker", name: "Fact checker", about: "Checks facts.", instructions: "Check." });
  expect(readDraft(f).workers.map((w) => w.name)).toContain("fact-checker");
  changeDraft(f, { kind: "remove-worker", worker: "fact-checker" });
  expect(existsSync(join(f, "workers/fact-checker"))).toBe(false);
  expect(() => changeDraft(f, { kind: "remove-worker", worker: "maker" })).toThrow("works on make");
  expect(() => changeDraft(f, { kind: "remove-worker", worker: "foreman" })).toThrow("needs its foreman");
  changeDraft(f, { kind: "add-start", name: "Weekly notes", cron: "30 10 * * 5", request: "Write the notes." });
  changeDraft(f, { kind: "start", start: "weekly-notes", on: false, cron: "0 10 * * 5", request: "Write them." });
  expect(readDraft(f).starts.find((s) => s.name === "weekly-notes")).toMatchObject({ title: "Weekly notes", on: false, cron: "0 10 * * 5", request: "Write them." });
  changeDraft(f, { kind: "remove-start", start: "weekly-notes" });
  expect(readDraft(f).starts).toHaveLength(1);
});

test("a file that cannot be read is named, and is never written over", () => {
  const f = draft();
  writeFileSync(join(f, "factory.yaml"), "name: [a\nb: }");
  expect(readDraft(f)).toMatchObject({ stages: [], unread: expect.stringContaining("factory.yaml cannot be read") });
  expect(readDraft(f).workers).toHaveLength(4);
  expect(() => changeDraft(f, { kind: "remove-stage", stage: "make" })).toThrow();
  expect(factory(f)).toBe("name: [a\nb: }");
  writeFileSync(join(f, "factory.yaml"), "blueprint:\n  stages: 3\n  start: x\n");
  expect(readDraft(f).stages).toEqual([]);
  writeFileSync(join(f, "factory.yaml"), "blueprint:\n  stages:\n    a: {prompt: {file: ../../secret}}\n    b:\n");
  expect(readDraft(f).stages.map((s) => [s.id, s.instructions])).toEqual([["a", ""], ["b", ""]]);
});

test("names", () => {
  expect(slug(" Release notes! ")).toBe("release-notes");
  expect(() => slug("///")).toThrow("letters or numbers");
});

test("no path leads out of the draft", () => {
  const f = draft();
  symlinkSync("/etc", join(f, "etc"));
  for (const path of ["../x", "/etc/passwd", "a/../../x", "etc/passwd", ".git/config", "", "a//b", "a\\b"]) expect(() => inside(f, path), path).toThrow();
  expect(inside(f, "workers/new/worker.md")).toMatch(/workers\/new\/worker\.md$/);
  expect(Object.keys(snapshot(f))).not.toContain("etc/passwd");
});

test("saving writes only what changed, and nothing over someone else's work", () => {
  const [f, target] = [draft(), temp()];
  mkdirSync(join(target, ".git"));
  writeFileSync(join(target, "notes.txt"), "mine");
  expect(bring(f, {}, target)).toContain("factory.yaml");
  const before = snapshot(f);
  changeDraft(f, { kind: "worker", worker: "maker", instructions: "Better." });
  changeDraft(f, { kind: "remove-start", start: "weekly-improvement" });
  writeFileSync(join(target, "workers/foreman/worker.md"), "changed there");
  expect(bring(f, before, target)).toEqual(["automations/weekly-improvement/automation.md", "workers/maker/worker.md"]);
  expect(readFileSync(join(target, "workers/foreman/worker.md"), "utf8")).toBe("changed there");
  expect(readFileSync(join(target, "notes.txt"), "utf8")).toBe("mine");
  expect(existsSync(join(target, "automations/weekly-improvement/automation.md"))).toBe(false);
  const next = snapshot(f);
  changeDraft(f, { kind: "worker", worker: "foreman", instructions: "Better too." });
  changeDraft(f, { kind: "worker", worker: "maker", instructions: "Best." });
  expect(() => bring(f, next, target)).toThrow("workers/foreman/worker.md");
  expect(readFileSync(join(target, "workers/maker/worker.md"), "utf8")).toContain("Better.");
});

test("a try is offered the keys of the workers and its login, and never a token for GitHub", () => {
  const harness = { type: "claude-code" };
  const config = {
    workers: { a: { harness, secrets: ["GITHUB_TOKEN", "PICTURE_KEY"] }, b: { harness: { ...harness, auth: { source: "secret", secretName: "OUR_LOGIN" } }, secrets: ["GH_TOKEN", "PICTURE_KEY"] } },
    scorers: { c: { harness, runner: { platform: { linux: { registryCredentialSecretName: "IMAGES" } } } } },
  };
  expect(triedKeys(config)).toEqual([{ name: "IMAGES", login: true }, { name: "OUR_LOGIN", login: true }, { name: "PICTURE_KEY", login: false }]);
  expect(triedKeys()).toEqual([]);
});
