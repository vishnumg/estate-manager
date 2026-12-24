import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Snapshot } from "./draft-files.ts";
import type { Draft, Project, Thread } from "../shared/types.ts";

export type Saved = {
  projects: Project[];
  threads: Thread[];
  drafts: SavedDraft[];
  /** When things were last looked at. `all` is the Inbox. */
  seen: Record<string, string>;
};

/** `before` is what was at its home when it was last the same, by path. `branch` holds its pull request. */
export type SavedDraft = Draft & { before: Snapshot; branch?: string };

/** Projects and the list of threads, in one file. Conversations are Claude Code's, work is ofrd's. */
export type Store = {
  readonly data: Readonly<Saved>;
  update<T>(change: (data: Saved) => T): T;
};

export function openStore(dir: string): Store {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "state.json");
  const data: Saved = { projects: [], threads: [], drafts: [], seen: {} };
  if (existsSync(file)) {
    try {
      Object.assign(data, JSON.parse(readFileSync(file, "utf8")));
    } catch {
      renameSync(file, `${file}.bad`);
      console.error(`${file} could not be read. It is kept as ${file}.bad.`);
    }
  }
  return {
    data,
    update(change) {
      const result = change(data);
      // Written beside it and renamed, so a crash never leaves half a file.
      writeFileSync(`${file}.new`, JSON.stringify(data, null, 1), { mode: 0o600 });
      chmodSync(`${file}.new`, 0o600);
      renameSync(`${file}.new`, file);
      return result;
    },
  };
}
