import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createSdkMcpServer, type Options, tool } from "@anthropic-ai/claude-agent-sdk";
import { githubPlace } from "../shared/github.ts";
import type { Draft, DraftChange, DraftHome, DraftPage, Factory, FactoryFile, FactoryFileText, Fault, NewDraft, NewTry } from "../shared/types.ts";
import { bring, copyFiles, hash, listAll, readIn, removeIn, type Snapshot, snapshot, writeIn } from "./draft-files.ts";
import { changeDraft, readDraft, slug } from "./draft-spec.ts";
import { Problem } from "./errors.ts";
import { type Config, type FactoryView, type Ofr, type Task, tooOld } from "./ofr.ts";
import { type Ran, run } from "./run.ts";
import type { Kept } from "./secrets.ts";
import type { SavedDraft, Store } from "./store.ts";
import { templateFiles, writeFiles } from "./template.ts";
import type { Threads } from "./threads.ts";
import { readYaml, showYaml } from "./yaml-file.ts";

const GUIDE = readFileSync(new URL("./factory-guide.md", import.meta.url), "utf8");

type Diagnostic = { severity: "error" | "warning"; file?: string; line?: number; message: string; help?: string };
type Validation = { diagnostics: Diagnostic[]; manifest?: Config["manifest"]; resolved?: Config["resolved"] };

/** Factories that are being made. Each is a folder of the app's own, and a conversation about it. */
export class Drafts {
  readonly #store: Store;
  readonly #ofr: Ofr;
  readonly #dir: string;
  readonly #changed: () => void;
  readonly #saving = new Set<string>();

  constructor(store: Store, ofr: Ofr, dir: string, changed: () => void) {
    this.#store = store;
    this.#ofr = ofr;
    this.#dir = dir;
    this.#changed = changed;
  }

  get list(): Draft[] {
    return this.#store.data.drafts.map(this.#public);
  }

  async create(ask: NewDraft): Promise<Draft> {
    const home = toHome(ask.home);
    const id = randomUUID();
    const folder = join(this.#dir, id);
    const from = ask.copy === undefined ? undefined : await this.#ofr.get<FactoryView>(`/factories/${encodeURIComponent(ask.copy)}`);
    const name = from && ask.name.trim() === from.name ? from.name : slug(ask.name);
    // A factory that is changed goes back where it is from. Another one with its name would be in its way.
    const changes = !!from && same(home, homeOf(from));
    if (changes) {
      const open = await this.#reopen(home, from.path);
      if (open) return open;
    } else if (home.kind === "github") {
      const seen = await git(tmpdir(), "ls-remote", "--quiet", `https://github.com/${home.repo}.git`, "HEAD");
      const ssh = seen.code === 0 ? seen : await git(tmpdir(), "ls-remote", "--quiet", `git@github.com:${home.repo}.git`, "HEAD");
      if (ssh.code !== 0) throw new Problem(`${home.repo} could not be read from GitHub. ${lastLine(seen)}`.trim());
    }
    if (!changes && home.kind === "folder" && existsSync(home.folder)) throw new Problem(`${home.folder} already exists. Choose another name or place.`, 409);
    let before: SavedDraft["before"] = {};
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (from) {
        copyFiles(from.path, folder);
        if (changes) before = snapshot(folder);
        else if (name !== from.name) rename(folder, name);
      } else {
        writeFiles(folder, templateFiles(name, home.kind === "github" ? { ...split(home.repo), folder: home.folder || "." } : undefined));
      }
    } catch (e) {
      rmSync(folder, { recursive: true, force: true });
      throw e;
    }
    const draft: SavedDraft = { id, name, home, changes, createdAt: new Date().toISOString(), before };
    this.#store.update((d) => void d.drafts.unshift(draft));
    this.#changed();
    return this.#public(draft);
  }

  /** The draft that already changes this factory. With nothing new of its own, it first takes over what the factory is now. */
  async #reopen(home: DraftHome, from: string): Promise<Draft | undefined> {
    const draft = this.#store.data.drafts.find((d) => same(d.home, home));
    if (!draft) return undefined;
    const folder = this.#folder(draft.id);
    const waits = draft.saved?.url && !["MERGED", "CLOSED"].includes(await stateOfPull(draft.saved.url, tmpdir()));
    if (waits || !alike(snapshot(folder), draft.before)) return this.#public(draft);
    for (const path of listAll(folder)) removeIn(folder, path);
    copyFiles(from, folder);
    this.#set(draft.id, { before: snapshot(folder), changes: true, saved: undefined, branch: undefined });
    return this.#public(this.#draft(draft.id));
  }

  async page(id: string): Promise<DraftPage> {
    const draft = this.#draft(id);
    const folder = this.#folder(id);
    const seen = await this.#validate(folder);
    return { faults: seen && toFaults(seen, folder), keys: await this.#keys(seen?.resolved), unsaved: !alike(snapshot(folder), draft.before), ...readDraft(folder) };
  }

  /** One sealed task with the draft as it is now. The factory is not added, and nothing reaches GitHub. */
  async try(id: string, { request, secrets, limitUsd }: NewTry, repo?: { owner: string; name: string }): Promise<string> {
    if (!request.trim()) throw new Problem("Say what it should do.");
    const folder = this.#folder(id);
    const seen = await this.#validate(folder);
    if (!seen) throw new Problem("Open Factory Runtime is not running.", 503);
    const wrong = toFaults(seen, folder).filter((f) => f.severity === "error");
    if (wrong.length) throw new Problem(`Not started, because the factory would not work:\n${wrong.map(sayFault).join("\n")}`);
    const task = await this.#ofr.post<Task>("/tries", { path: folder, prompt: request.trim(), secrets, limitUsd, ...(repo && { repo }) }).catch(tooOld);
    this.#set(id, { tries: [{ id: task.id, config: justStages(seen) }, ...(this.#draft(id).tries ?? [])].slice(0, 20) });
    return task.id;
  }

  change(id: string, change: DraftChange): void {
    changeDraft(this.#folder(id), change);
  }

  files(id: string): FactoryFile[] {
    const folder = this.#folder(id);
    return listAll(folder).map((path) => ({ path, size: readIn(folder, path)?.length ?? 0 }));
  }

  file(id: string, path: string): FactoryFileText {
    const content = readIn(this.#folder(id), path);
    if (!content) throw new Problem(`${path} is not in this draft any more.`, 404);
    if (content.includes(0)) throw new Problem(`${path} is not a text.`);
    return { path, text: content.toString("utf8"), base: hash(content) };
  }

  /** A draft may be wrong for a while, so this saves what was typed as it is. */
  saveFiles(id: string, files: FactoryFileText[]): void {
    const folder = this.#folder(id);
    for (const f of files) {
      const now = readIn(folder, f.path);
      if ((now ? hash(now) : "") !== f.base) throw new Problem(`${f.path} changed meanwhile. Discard your changes to see it as it is now.`, 409);
    }
    for (const f of files) writeIn(folder, f.path, f.text);
  }

  /** Says something about a draft to Claude. The first message starts the conversation. */
  async say(id: string, text: string, threads: Threads): Promise<void> {
    const { thread } = this.#draft(id);
    if (thread && this.#store.data.threads.some((t) => t.id === thread)) return threads.send(thread, text);
    const made = await threads.start({ draft: id }, text, "acceptEdits", "");
    this.#set(id, { thread: made.id });
  }

  async remove(id: string, threads: Threads): Promise<void> {
    const { thread } = this.#draft(id);
    if (thread) await threads.remove(thread).catch(() => {});
    this.#store.update((d) => void (d.drafts = d.drafts.filter((x) => x.id !== id)));
    rmSync(join(this.#dir, id), { recursive: true, force: true });
    this.#changed();
  }

  /** Where the conversation about a draft works, and what it knows and may do. */
  place(id: string): { folder: string; options: Partial<Options> } {
    const { name, home } = this.#draft(id);
    const folder = this.#folder(id);
    const lives =
      home.kind === "github"
        ? `It will be saved in ${home.folder ? `the folder \`${home.folder}\` of` : "the root of"} the GitHub repository ${home.repo}, which is its own repository.`
        : "It will be saved in a folder on this computer, so it has no repository of its own.";
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const check = tool("check_factory", "Checks the whole factory in this folder with ofr, and says what is wrong and where.", {}, async () => {
      const faults = await this.#check(folder);
      const says = !faults ? "ofr does not run now, so the draft could not be checked." : faults.map(sayFault).join("\n") || "No errors.";
      return { content: [{ type: "text", text: says }] };
    }, { alwaysLoad: true });
    return {
      folder,
      options: {
        systemPrompt: { type: "preset", preset: "claude_code", append: `${GUIDE}\n# This draft\n\nThe factory is called ${name}. ${lives} The person's time zone is ${zone}.` },
        // What a copied factory brings along are files to work on, not settings to follow.
        settingSources: ["user"],
        mcpServers: { factory: createSdkMcpServer({ name: "factory", tools: [check] }) },
        allowedTools: ["mcp__factory__check_factory"],
      },
    };
  }

  /** Puts the draft at its home: into the folder on this computer, or as a pull request. */
  async save(id: string, add: (from: { path: string }) => Promise<Factory>): Promise<{ factory?: string }> {
    const draft = this.#draft(id);
    const folder = this.#folder(id);
    const wrong = (await this.#check(folder))?.filter((f) => f.severity === "error");
    if (!wrong) throw new Problem("Open Factory Runtime is not running, so the draft cannot be checked.", 503);
    if (wrong.length) throw new Problem(`Not saved, because the factory would not work:\n${wrong.map(sayFault).join("\n")}`);
    if (this.#saving.has(id)) throw new Problem("It is being saved already.", 409);
    this.#saving.add(id);
    // What is saved is one state, also when Claude goes on writing.
    const still = mkdtempSync(join(tmpdir(), "estate-manager-"));
    try {
      copyFiles(folder, join(still, "draft"));
      const now = snapshot(join(still, "draft"));
      const at = new Date().toISOString();
      if (draft.home.kind === "folder") {
        const path = draft.home.folder;
        mkdirSync(path, { recursive: true });
        bring(join(still, "draft"), draft.before, path);
        this.#set(id, { before: now, saved: { at } });
        const added = await add({ path });
        return { factory: added.name };
      }
      const made = await propose(draft, draft.home, join(still, "draft"), join(still, "clone"));
      this.#set(id, { before: now, branch: made.branch, saved: { at, url: made.url, opened: made.opened } });
      return {};
    } finally {
      this.#saving.delete(id);
      rmSync(still, { recursive: true, force: true });
    }
  }

  async #check(folder: string): Promise<Fault[] | null> {
    const seen = await this.#validate(folder);
    return seen && toFaults(seen, folder);
  }
  /** Null when ofrd does not run. */
  async #validate(folder: string): Promise<Validation | null> {
    try {
      return await this.#ofr.post<Validation>("/validate", { path: folder });
    } catch (e) {
      if (e instanceof Problem && e.status === 503) return null;
      throw e;
    }
  }

  async #keys(config?: Config["resolved"]): Promise<DraftPage["keys"]> {
    const keys = triedKeys(config);
    if (!keys.length) return [];
    const kept = await this.#ofr.get<Kept[]>("/secrets").catch(() => []);
    return keys.map((k) => ({ ...k, set: kept.some((x) => x.name === k.name) }));
  }

  #draft(id: string): SavedDraft {
    const draft = this.#store.data.drafts.find((d) => d.id === id);
    if (!draft) throw new Problem("This draft does not exist any more.", 404);
    return draft;
  }
  #folder(id: string): string {
    this.#draft(id);
    const folder = join(this.#dir, id);
    if (!existsSync(folder)) throw new Problem("The files of this draft are no longer there.", 409);
    return folder;
  }
  #set(id: string, change: Partial<SavedDraft>): void {
    this.#store.update((d) => {
      const draft = d.drafts.find((x) => x.id === id);
      if (draft) Object.assign(draft, change);
    });
    this.#changed();
  }
  #public = ({ before: _, branch: __, tries: ___, ...draft }: SavedDraft): Draft => draft;
}

function toFaults({ diagnostics }: Validation, folder: string): Fault[] {
  return diagnostics.map((d) => ({
    severity: d.severity,
    text: d.message,
    ...(d.file && { file: d.file.startsWith(`${folder}/`) ? d.file.slice(folder.length + 1) : d.file }),
    ...(d.line && { line: d.line }),
    ...(d.help && { help: d.help }),
  }));
}

/** The secrets a try can be given: what its workers use, and what it signs in with. ofrd never gives it a token for GitHub. */
export function triedKeys(config?: Config["resolved"]): { name: string; login: boolean }[] {
  const all = [...Object.values(config?.workers ?? {}), ...Object.values(config?.scorers ?? {})];
  const logins = new Set(
    all.flatMap((w) => [w.harness.auth?.source === "secret" ? w.harness.auth.secretName : undefined, w.runner?.platform?.linux?.registryCredentialSecretName]).filter((n) => n !== undefined),
  );
  const used = new Set([...logins, ...Object.values(config?.workers ?? {}).flatMap((w) => w.secrets ?? [])]);
  return [...used].filter((n) => n !== "GITHUB_TOKEN" && n !== "GH_TOKEN").sort().map((name) => ({ name, login: logins.has(name) }));
}

/** Of a factory's configuration, what shows how far work is. */
function justStages({ manifest, resolved }: Validation): Config {
  const inline = Object.entries(resolved?.stages ?? {}).map(([name, s]) => [name, { stage: { execution: s.stage?.execution } }]);
  const { start, stages = {} } = manifest?.blueprint ?? {};
  const short = Object.entries(stages).map(([name, s]) => [name, { displayName: s.displayName, to: s.to }]);
  return { manifest: { blueprint: { ...(start && { start: { to: start.to } }), stages: Object.fromEntries(short) } }, resolved: { stages: Object.fromEntries(inline) } };
}

const alike = (a: Snapshot, b: Snapshot) => Object.keys({ ...a, ...b }).every((path) => a[path] === b[path]);
const sayFault = (f: Fault) => `${f.file ? `${f.file}${f.line ? `:${f.line}` : ""}: ` : ""}${f.severity}: ${f.text}${f.help ? ` (${f.help})` : ""}`;

const REPO = /^[A-Za-z0-9][\w.-]{0,99}\/(?!\.{1,2}$)[A-Za-z0-9_.][\w.-]{0,99}$/;
function toHome(home: DraftHome): DraftHome {
  if (home.kind === "folder") {
    const folder = resolve(home.folder.replace(/^~(?=\/|$)/, homedir()));
    if (!isAbsolute(home.folder.replace(/^~(?=\/|$)/, homedir()))) throw new Problem("Choose a folder on this computer.");
    return { kind: "folder", folder };
  }
  const { repo } = githubPlace(home.repo);
  if (!REPO.test(repo)) throw new Problem("Write the repository as owner/name.");
  const folder = home.folder.split("/").filter(Boolean);
  if (folder.some((p) => !/^[\w.-]+$/.test(p) || /^\.+$/.test(p) || p === ".git")) throw new Problem("A folder's name can have letters, numbers, dots, dashes and underscores.");
  return { kind: "github", repo, folder: folder.join("/") };
}
export const homeOf = (f: FactoryView): DraftHome => (f.github ? { kind: "github", repo: f.github.repo, folder: f.github.folder ?? "" } : { kind: "folder", folder: f.path });
const same = (a: DraftHome, b: DraftHome) =>
  a.kind === "github" && b.kind === "github" ? a.repo.toLowerCase() === b.repo.toLowerCase() && a.folder === b.folder : a.folder === b.folder && a.kind === b.kind;
const split = (repo: string) => ({ owner: repo.split("/")[0] ?? "", repo: repo.split("/")[1] ?? "" });

/** A copy under another name has to say that name, or ofr would take it for the first. */
function rename(folder: string, name: string): void {
  const doc = readYaml(readIn(folder, "factory.yaml")?.toString("utf8") ?? "");
  if (doc.errors.length) return;
  doc.set("name", name);
  writeIn(folder, "factory.yaml", showYaml(doc));
}

const lastLine = (r: Ran) => r.err.trim().split("\n").at(-1) ?? "";
/** Git with the user's own sign-in, or else with that of GitHub's command line tool. */
const git = (cwd: string, ...args: string[]) => run("git", ["-c", "credential.https://github.com.helper=!gh auth git-credential", ...args], cwd, 300_000);

/** Pushes the draft on a branch of its own and opens a pull request, or adds to the one that is open. */
async function propose(draft: SavedDraft, home: DraftHome & { kind: "github" }, files: string, clone: string): Promise<{ branch: string; url: string; opened: boolean }> {
  const { repo, folder } = home;
  const parent = resolve(clone, "..");
  let cloned = await git(parent, "clone", "--quiet", "--depth", "1", "--no-single-branch", `https://github.com/${repo}.git`, clone);
  if (cloned.code !== 0) {
    const https = cloned;
    rmSync(clone, { recursive: true, force: true });
    cloned = await git(parent, "clone", "--quiet", "--depth", "1", "--no-single-branch", `git@github.com:${repo}.git`, clone);
    if (cloned.code !== 0) throw new Problem(`${repo} could not be read from GitHub. ${lastLine(https)}`);
  }
  if ((await git(clone, "rev-parse", "--verify", "--quiet", "HEAD")).code !== 0) throw new Problem(`${repo} is empty. Add a first file to it on GitHub, such as a README, and save again.`, 409);
  const main = (await git(clone, "rev-parse", "--abbrev-ref", "HEAD")).out.trim();

  const open = draft.branch && draft.saved?.opened && (await stateOfPull(draft.saved.url ?? "", parent)) === "OPEN" ? draft.branch : undefined;
  const branch = open ?? `factory-${slug(draft.name).slice(0, 40)}-${randomBytes(3).toString("hex")}`;
  const checkedOut = open ? await git(clone, "checkout", "--quiet", open) : await git(clone, "checkout", "--quiet", "-b", branch);
  if (checkedOut.code !== 0) throw new Problem(`The branch ${branch} could not be opened. ${lastLine(checkedOut)}`);

  const target = folder ? join(clone, folder) : clone;
  mkdirSync(target, { recursive: true });
  bring(files, draft.before, target);
  await must(git(clone, "add", "--all", "--force", "--", folder || "."), "The files could not be added.");
  if ((await git(clone, "diff", "--cached", "--quiet")).code === 0) {
    if (open) return { branch, url: draft.saved?.url ?? "", opened: true };
    throw new Problem(`${repo} already holds exactly this.`, 409);
  }
  const title = `${draft.changes || open ? "Change" : "Add"} the factory ${draft.name}`;
  await must(git(clone, "commit", "--quiet", "-m", title), "Git could not commit it.");
  await must(git(clone, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`), `${repo} did not take the change.`);
  if (open) return { branch, url: draft.saved?.url ?? "", opened: true };

  const body = `${draft.changes ? "Changes" : "Adds"} the factory \`${draft.name}\`${folder ? ` in \`${folder}\`` : ""}. Its files are valid Open Factory Spec, checked by ofr.\n\nMade in Estate Manager.`;
  const pr = await run("gh", ["pr", "create", "--repo", repo, "--base", main, "--head", branch, "--title", title, "--body", body], clone, 120_000);
  const url = /https:\/\/\S+\/pull\/\d+/.exec(pr.out)?.[0];
  if (pr.code === 0 && url) return { branch, url, opened: true };
  // The branch is there, so the person can open it by hand.
  const named = (name: string) => name.split("/").map(encodeURIComponent).join("/");
  return { branch, url: `https://github.com/${repo}/compare/${named(main)}...${named(branch)}?expand=1`, opened: false };
}

async function must(ran: Promise<Ran>, what: string): Promise<void> {
  const done = await ran;
  if (done.code !== 0) throw new Problem(`${what} ${lastLine(done)}`.trim());
}
/** OPEN, MERGED or CLOSED, or nothing when GitHub's command line tool cannot say. */
async function stateOfPull(url: string, cwd: string): Promise<string> {
  const seen = await run("gh", ["pr", "view", url, "--json", "state", "--jq", ".state"], cwd, 60_000);
  return seen.code === 0 ? seen.out.trim() : "";
}
