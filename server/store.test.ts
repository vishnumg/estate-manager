import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { openStore } from "./store.ts";

const dir = () => mkdtempSync(join(tmpdir(), "oi-store-"));
const project = { id: "p", name: "star-atlas", folder: "/x", repo: null };

test("keeps what was saved, readable by its owner only", () => {
  const at = dir();
  openStore(at).update((d) => d.projects.push(project));
  expect(openStore(at).data.projects).toEqual([project]);
  expect(statSync(join(at, "state.json")).mode & 0o777).toBe(0o600);
});

test("keeps a file it cannot read, and starts empty", () => {
  const at = dir();
  writeFileSync(join(at, "state.json"), "{ half");
  expect(openStore(at).data).toEqual({ projects: [], threads: [], drafts: [], remote: {}, devices: [], alerts: { asks: true, delivered: true, problem: true, turn: false }, seen: {} });
  expect(readFileSync(join(at, "state.json.bad"), "utf8")).toBe("{ half");
});
