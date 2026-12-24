import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { listFolders, makeProject, parseRemote, readRepo } from "./git.ts";

const dir = () => mkdtempSync(join(tmpdir(), "oi-git-"));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });

test("knows GitHub remotes", () => {
  for (const url of [
    "https://github.com/a/b.git",
    "https://github.com/a/b",
    "https://token@github.com/a/b.git",
    "git@github.com:a/b.git",
    "ssh://git@github.com/a/b",
  ])
    expect(parseRemote(url), url).toBe("a/b");
  expect(parseRemote("git@github.com:a/b.js.git")).toBe("a/b.js");
  for (const url of ["https://gitlab.com/a/b.git", "https://github.com.evil.example/a/b", "/home/me/b"])
    expect(parseRemote(url), url).toBeNull();
});

test("reads a repository, also before its first commit", async () => {
  const at = dir();
  expect(await readRepo(at)).toEqual({ repo: null, branch: null, changed: 0 });
  git(at, "init", "-q", "-b", "main");
  git(at, "remote", "add", "origin", "git@github.com:a/b.git");
  writeFileSync(join(at, "x"), "1");
  expect(await readRepo(at)).toEqual({ repo: "a/b", branch: "main", changed: 1 });
});

test("never takes over a folder that holds something else", async () => {
  const at = dir();
  mkdirSync(join(at, "b"));
  await expect(makeProject({ kind: "github", repo: "a/b" }, at)).rejects.toThrow("already exists");
  await expect(makeProject({ kind: "new", name: "b", isPublic: false, about: "" }, at)).rejects.toThrow("already exists");
});

test("uses a clone that is already there", async () => {
  const at = dir();
  mkdirSync(join(at, "b"));
  git(join(at, "b"), "init", "-q");
  git(join(at, "b"), "remote", "add", "origin", "https://github.com/A/b.git");
  expect(await makeProject({ kind: "github", repo: "a/b" }, at)).toEqual({ folder: join(at, "b"), name: "b" });
});

test("refuses names that are paths or options", async () => {
  const at = dir();
  for (const repo of ["b", "a/..", "a/b/c", "--x/b", "a/--upload-pack=x"])
    await expect(makeProject({ kind: "github", repo }, at), repo).rejects.toThrow("owner/name");
  for (const name of ["", "..", "a/b", "-x"])
    await expect(makeProject({ kind: "new", name, isPublic: false, about: "" }, at), name).rejects.toThrow("A name can have");
});

test("lists folders, and marks repositories", async () => {
  const at = dir();
  mkdirSync(join(at, "b", ".git"), { recursive: true });
  mkdirSync(join(at, "a"));
  mkdirSync(join(at, ".hidden"));
  writeFileSync(join(at, "file"), "");
  const list = await listFolders(at);
  expect(list.folders.map((f) => [f.name, f.git])).toEqual([["a", false], ["b", true]]);
  await expect(listFolders(join(at, "gone"))).rejects.toThrow("is not a folder");
});
