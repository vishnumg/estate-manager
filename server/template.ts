import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("./template", import.meta.url));

export type Home = { owner: string; repo: string; folder: string };

/** The parts that let a factory improve itself. They need a repository to send a change to. */
const IMPROVES = ["workers/improver/worker.md", "stages/improve.md", "automations/weekly-improvement/automation.md"];

/** A small factory that is ready to run, by path. With a home, it can improve itself. */
export function templateFiles(name: string, home?: Home): Map<string, string> {
  const files = (readdirSync(ROOT, { recursive: true }) as string[]).filter((f) => statSync(join(ROOT, f)).isFile()).sort();
  return new Map(
    files.filter((f) => home || !IMPROVES.includes(f)).map((f) => [f.replaceAll("\\", "/"), fill(readFileSync(join(ROOT, f), "utf8"), name, home)]),
  );
}

/** Lines between `#if improves`, `#else` and `#end` stay only in the factory they are for. */
function fill(text: string, name: string, home?: Home): string {
  let keep = true;
  const kept = text.split("\n").filter((line) => {
    if (line === "#if improves") keep = home !== undefined;
    else if (line === "#else") keep = !keep;
    else if (line === "#end") keep = true;
    else return keep;
    return false;
  });
  const values: Record<string, string> = { name, owner: home?.owner ?? "", repo: home?.repo ?? "", folder: home?.folder ?? "" };
  return kept.join("\n").replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? "");
}

export function writeFiles(folder: string, files: Map<string, string>): void {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}
