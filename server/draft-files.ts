import { createHash } from "node:crypto";
import { chmodSync, type Dirent, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { Problem } from "./errors.ts";

const SKIPPED = new Set([".git", "node_modules", ".DS_Store"]);
const MOST = 500;

/** Every file of a factory, by path. Links are left out, because they may lead anywhere. */
export function listAll(folder: string): string[] {
  const found: string[] = [];
  const walk = (at: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(folder, at), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIPPED.has(e.name)) continue;
      const path = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path);
      else if (e.isFile()) found.push(path);
      if (found.length > MOST) throw new Problem(`${folder} holds more than ${MOST} files, so it is not a factory's folder.`);
    }
  };
  walk("");
  return found;
}

/** The place of a file in a folder. Refuses a path that leads out of it, also through a link. */
export function inside(folder: string, path: string): string {
  const parts = path.split("/");
  if (!path || path.includes("\\") || path.includes("\0") || parts.some((p) => !p || p === "." || p === ".." || SKIPPED.has(p)))
    throw new Problem(`${path || "This"} is not a file of the factory.`);
  let at = realpathSync(folder);
  for (const part of parts) {
    at += sep + part;
    try {
      if (lstatSync(at).isSymbolicLink()) throw new Problem(`${path} is a link, so it cannot be used here.`);
    } catch (e) {
      if (e instanceof Problem) throw e;
      break;
    }
  }
  return join(realpathSync(folder), ...parts);
}

export function readIn(folder: string, path: string): Buffer | null {
  try {
    return readFileSync(inside(folder, path));
  } catch (e) {
    if (e instanceof Problem) throw e;
    return null;
  }
}

/** With `like`, the file can be run as a program if that one can. */
export function writeIn(folder: string, path: string, content: string | Buffer, like?: string): void {
  const file = inside(folder, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  if (like) chmodSync(file, lstatSync(like).mode & 0o111 ? 0o755 : 0o644);
}

export const removeIn = (folder: string, path: string): void => rmSync(inside(folder, path), { force: true, recursive: true });

export const hash = (content: string | Buffer): string => createHash("sha256").update(content).digest("hex");

/** What each file holds, as a hash. */
export type Snapshot = Record<string, string>;

export const snapshot = (folder: string): Snapshot =>
  Object.fromEntries(listAll(folder).map((path) => [path, hash(readIn(folder, path) ?? "")]));

/**
 * Brings what changed in a draft since `before` to the place it is saved in. Files that
 * someone else changed there meanwhile are never overwritten: then nothing is written.
 */
export function bring(draft: string, before: Snapshot, target: string): string[] {
  const now = snapshot(draft);
  const paths = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((p) => before[p] !== now[p]);
  const there = (p: string) => {
    const content = readIn(target, p);
    return content === null ? undefined : hash(content);
  };
  const other = paths.filter((p) => there(p) !== before[p] && there(p) !== now[p]);
  if (other.length)
    throw new Problem(`Not saved, because ${other.length === 1 ? "this file is" : "these files are"} already there and different: ${other.slice(0, 5).join(", ")}${other.length > 5 ? " and more" : ""}.`, 409);
  for (const p of paths) {
    const content = now[p] === undefined ? null : readIn(draft, p);
    if (content === null) removeIn(target, p);
    else writeIn(target, p, content, inside(draft, p));
  }
  return paths;
}

/** A copy of a factory's files, without its history. */
export function copyFiles(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const p of listAll(from)) writeIn(to, p, readIn(from, p) ?? "", inside(from, p));
}
