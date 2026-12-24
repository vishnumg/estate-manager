import { existsSync, statSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Folder, NewProject } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import { run } from "./run.ts";

/** owner/name of a GitHub remote, or null for any other. */
export function parseRemote(url: string): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
    url.trim(),
  );
  return m ? `${m[1]}/${m[2]}` : null;
}

export type Repo = { repo: string | null; branch: string | null; changed: number };

export async function readRepo(folder: string): Promise<Repo> {
  const [remote, status] = await Promise.all([
    run("git", ["remote", "get-url", "origin"], folder),
    run("git", ["status", "--porcelain", "--branch"], folder),
  ]);
  if (status.code !== 0) return { repo: null, branch: null, changed: 0 };
  const [head = "", ...files] = status.out.split("\n").filter(Boolean);
  const branch = /^## (?:No commits yet on )?(.+?)(?:\.\.\.|$)/.exec(head)?.[1] ?? null;
  return { repo: remote.code === 0 ? parseRemote(remote.out) : null, branch, changed: files.length };
}

export const isFolder = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

const NAME = /^(?!\.{1,2}$)[\w.-]{1,100}$/;

/** Make the project's folder, as asked. Returns the folder and the project's name. */
export async function makeProject(ask: NewProject, parent: string): Promise<{ folder: string; name: string }> {
  if (ask.kind === "folder") {
    const folder = resolve(ask.folder.replace(/^~(?=\/|$)/, homedir()));
    if (!isAbsolute(folder) || !isFolder(folder)) throw new Problem(`${ask.folder} is not a folder on this computer.`);
    return { folder, name: basename(folder) };
  }

  if (ask.kind === "github") {
    const repo = parseRemote(ask.repo) ?? ask.repo.trim();
    const [owner = "", name = "", more] = repo.split("/");
    if (!NAME.test(owner) || !NAME.test(name) || more !== undefined || owner.startsWith("-") || name.startsWith("-"))
      throw new Problem("Write the repository as owner/name.");
    const folder = join(parent, name);
    if (existsSync(folder)) {
      // Cloned before: use it, if it really is that repository.
      if ((await readRepo(folder)).repo?.toLowerCase() === repo.toLowerCase()) return { folder, name };
      throw new Problem(`${folder} already exists and holds something else.`, 409);
    }
    await mkdir(parent, { recursive: true });
    const gh = await run("gh", ["repo", "clone", repo, folder], parent, 300_000);
    if (gh.code !== 0) {
      const git = await run("git", ["clone", `https://github.com/${repo}.git`, folder], parent, 300_000);
      if (git.code !== 0) throw new Problem(`${repo} could not be cloned. ${lastLine(git.err)}`);
    }
    return { folder, name };
  }

  const name = ask.name.trim();
  if (!NAME.test(name) || name.startsWith("-"))
    throw new Problem("A name can have letters, numbers, dots, dashes and underscores.");
  const folder = join(parent, name);
  if (existsSync(folder)) throw new Problem(`${folder} already exists.`, 409);
  await mkdir(parent, { recursive: true });
  const about = ask.about.trim().replace(/\s+/g, " ");
  const args = ["repo", "create", name, ask.isPublic ? "--public" : "--private", "--clone", "--add-readme"];
  if (about) args.push("--description", about);
  const made = await run("gh", args, parent, 120_000);
  if (made.code === 127) throw new Problem("Creating a repository needs the GitHub command line tool, gh.");
  if (made.code !== 0) throw new Problem(`GitHub did not create it. ${lastLine(made.err)}`);
  return { folder, name };
}

const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

/** The folders inside one folder, for choosing a project. Hidden ones are left out. */
export async function listFolders(path: string): Promise<Folder> {
  const folder = resolve(path || homedir());
  if (!isFolder(folder)) throw new Problem(`${path} is not a folder on this computer.`, 404);
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => {
    throw new Problem(`${folder} cannot be opened.`, 403);
  });
  const folders = entries
    .filter((e) => !e.name.startsWith(".") && isFolder(join(folder, e.name)))
    .map((e) => ({ name: e.name, path: join(folder, e.name), git: existsSync(join(folder, e.name, ".git")) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const parent = dirname(folder);
  return { path: folder, parent: parent === folder ? null : parent, folders };
}
