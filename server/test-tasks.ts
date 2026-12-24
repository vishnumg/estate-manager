import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isSeq } from "yaml";
import type { NewTestTask, TestTask } from "../shared/types.ts";
import { slug } from "./draft-spec.ts";
import { Problem } from "./errors.ts";
import { readYaml, showYaml } from "./yaml-file.ts";

/** Test tasks in ofr's format, `benchmarks/<suite>/tasks/<task>.yaml`, in a folder for those that the improving worker sees and one for the others. */
export type Folders = { visible?: string | null; hidden?: string | null };
type Suite = { name?: string; scopeMode?: string; worker?: string; stage?: string; tasks?: unknown };
type File = { title?: string; prompt?: string; successCriteria?: string; startingRepoRefs?: unknown[]; "x-answer"?: unknown };

const suites = (folder: string): string[] => {
  const at = join(folder, "benchmarks");
  return existsSync(at) ? readdirSync(at).filter((s) => existsSync(join(at, s, "suite.yaml"))).sort() : [];
};
const suiteFile = (folder: string, suite: string) => join(folder, "benchmarks", suite, "suite.yaml");
const taskFile = (folder: string, suite: string, task: string) => join(folder, "benchmarks", suite, "tasks", `${task}.yaml`);
const read = <T>(file: string) => (readYaml(readFileSync(file, "utf8")).toJS() ?? {}) as T;
const text = (x: unknown) => (typeof x === "string" ? x.trim() : "");

export function readTests(folders: Folders): { tasks: TestTask[]; unread?: string } {
  const tasks: TestTask[] = [];
  let unread: string | undefined;
  for (const [hidden, folder] of [
    [false, folders.visible],
    [true, folders.hidden],
  ] as const) {
    if (!folder) continue;
    for (const suite of suites(folder)) {
      try {
        const listed = read<Suite>(suiteFile(folder, suite)).tasks;
        for (const task of Array.isArray(listed) ? listed.map(String) : []) {
          const f = read<File>(taskFile(folder, suite, task));
          tasks.push({
            id: `${suite}/${task}`,
            hidden,
            title: text(f.title) || task,
            request: text(f.prompt),
            good: text(f.successCriteria),
            answer: text(f["x-answer"]),
            repos: (f.startingRepoRefs ?? []).filter((r): r is string => typeof r === "string"),
          });
        }
      } catch {
        unread ??= join(folder, "benchmarks", suite);
      }
    }
  }
  return { tasks, ...(unread && { unread }) };
}

/** Writes one, new or changed. Settings that the app does not show stay. */
export function writeTest(folder: string, task: NewTestTask, id?: string): string {
  const [suite, name] = id ? place(id) : [suiteFor(folder), free(folder, task.title)];
  const file = taskFile(folder, suite, name);
  if (id && !existsSync(file)) throw new Problem("This test task is not there any more.", 404);
  const doc = readYaml(id ? readFileSync(file, "utf8") : "{}");
  if (!id) doc.contents = doc.createNode({}) as never;
  const set = (key: string, value: unknown) => (value ? doc.set(key, value) : doc.delete(key));
  set("title", task.title.trim());
  set("prompt", block(task.request));
  set("successCriteria", block(task.good));
  set("x-answer", task.answer.trim());
  if (!id) set("startingRepoRefs", task.repos.length ? task.repos : undefined);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, showYaml(doc));
  if (!id) list(folder, suite, (all) => [...all, name]);
  return `${suite}/${name}`;
}

export function removeTest(folder: string, id: string): void {
  const [suite, name] = place(id);
  list(folder, suite, (all) => all.filter((t) => t !== name));
  rmSync(taskFile(folder, suite, name), { force: true });
}

const block = (t: string) => (t.includes("\n") ? `${t.trim()}\n` : t.trim());

function place(id: string): [string, string] {
  const [suite = "", name = "", more] = id.split("/");
  if (!/^[\w-][\w.-]*$/.test(suite) || !/^[\w-][\w.-]*$/.test(name) || more !== undefined) throw new Problem("There is no such test task.", 404);
  return [suite, name];
}

/** Where a new one goes: beside the others that try the whole factory. */
function suiteFor(folder: string): string {
  const known = suites(folder).find((s) => read<Suite>(suiteFile(folder, s)).scopeMode === "task");
  if (known) return known;
  let name = "tests";
  for (let n = 2; suites(folder).includes(name); n++) name = `tests-${n}`;
  mkdirSync(join(folder, "benchmarks", name, "tasks"), { recursive: true, mode: 0o700 });
  writeFileSync(suiteFile(folder, name), "name: Tests\nscopeMode: task\ntasks: []\n");
  return name;
}

function free(folder: string, title: string): string {
  const base = slug(title).slice(0, 50).replace(/-+$/, "");
  const taken = new Set(suites(folder).flatMap((s) => readdirSync(join(folder, "benchmarks", s, "tasks"), { withFileTypes: true }).map((f) => f.name)));
  let name = base;
  for (let n = 2; taken.has(`${name}.yaml`); n++) name = `${base}-${n}`;
  return name;
}

function list(folder: string, suite: string, change: (all: string[]) => string[]): void {
  const file = suiteFile(folder, suite);
  const doc = readYaml(readFileSync(file, "utf8"));
  const tasks = doc.get("tasks");
  const node = doc.createNode(change(isSeq(tasks) ? (tasks.toJSON() as string[]) : []));
  if (isSeq(node) && isSeq(tasks)) node.flow = tasks.flow ?? false;
  doc.set("tasks", node);
  writeFileSync(file, showYaml(doc));
}

/** The folders that a person has, one inside the other: `visible` and `hidden`, each with `benchmarks`. */
export function foldersIn(path: string): { visible: string; hidden: string } {
  const folder = resolve(path.trim().replace(/^~(?=\/|$)/, homedir()));
  const [visible, hidden] = [join(folder, "visible"), join(folder, "hidden")];
  const fits = (f: string) => existsSync(join(f, "benchmarks")) && statSync(join(f, "benchmarks")).isDirectory();
  if (!isAbsolute(folder) || !fits(visible) || !fits(hidden)) throw new Problem("This folder needs a folder visible and a folder hidden, each with a folder benchmarks in it.");
  return { visible, hidden };
}

/** Both folders, with nothing in them yet. */
export function makeFolders(at: string): { visible: string; hidden: string } {
  const made = { visible: join(at, "visible"), hidden: join(at, "hidden") };
  for (const f of Object.values(made)) mkdirSync(join(f, "benchmarks"), { recursive: true, mode: 0o700 });
  return made;
}
