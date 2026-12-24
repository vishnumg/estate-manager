import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Snapshot } from "./draft-files.ts";
import type { AlertKinds, Draft, Project, Thread, Way } from "../shared/types.ts";
import type { Config } from "./ofr.ts";

export type Saved = {
  projects: Project[];
  threads: Thread[];
  drafts: SavedDraft[];
  remote: SavedRemote;
  devices: SavedDevice[];
  alerts: AlertKinds;
  /** When things were last looked at. `all` is the Inbox. */
  seen: Record<string, string>;
};

/** `before` is what was at its home when it was last the same, by path. `branch` holds its pull request. */
export type SavedDraft = Draft & {
  before: Snapshot;
  branch?: string;
  /** What was tried, the newest first, with the stages it had then. */
  tries?: { id: string; config: Config }[];
};

/** How the app is opened from elsewhere. `target` is where Tailscale leads. */
export type SavedRemote = {
  tailscale?: { host: string; target: string };
  cloudflare?: { host: string; team: string; audience: string; emails: string[] };
};
/** Of its sign-in only a hash is kept. */
export type SavedDevice = {
  id: string;
  name: string;
  way: Way;
  hash: string;
  seenAt: string;
  push?: { endpoint: string; keys: { p256dh: string; auth: string } };
};

/** Projects and the list of threads, in one file. Conversations are Claude Code's, work is ofrd's. */
export type Store = {
  readonly data: Readonly<Saved>;
  update<T>(change: (data: Saved) => T): T;
};

export function openStore(dir: string): Store {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "state.json");
  const data: Saved = { projects: [], threads: [], drafts: [], remote: {}, devices: [], alerts: { asks: true, delivered: true, problem: true, turn: false }, seen: {} };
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
