import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { FoundKey } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import { type Ran, run as runProgram } from "./run.ts";

const MARK = "estate-manager-reads-names";
/** Reads one entry of the system's keychain, with the library that wrote it. */
const READ = 'import sys, keyring; sys.stdout.write(keyring.get_password("superqode-web", sys.argv[1]) or "")';

type Env = Record<string, string>;
export type Places = {
  shell?: () => Promise<Env>;
  run?: typeof runProgram;
  /** What SuperQode Web keeps, without any value. */
  settings?: string;
};

/** Keys that this computer has already. Values are read again when they are saved, and never leave the server. */
export class FoundKeys {
  readonly #shell: () => Promise<Env>;
  readonly #run: typeof runProgram;
  readonly #settings: string;
  constructor({ shell = shellEnv, run = runProgram, settings = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "superqode-web/web-settings.json") }: Places = {}) {
    this.#shell = shell;
    this.#run = run;
    this.#settings = settings;
  }

  /** Where the names have a value. This does not open the keychain. */
  async find(names: string[]): Promise<FoundKey[]> {
    if (!names.length) return [];
    const forGitHub: string[] = names.filter((n) => n === "GITHUB_TOKEN" || n === "GH_TOKEN");
    const [env, gh] = await Promise.all([this.#shell(), forGitHub.length ? this.#gh() : ""]);
    const kept = this.#kept();
    return names.flatMap((name): FoundKey[] => [
      ...(env[name]?.trim() ? [{ name, from: "shell" as const }] : []),
      ...kept.filter((k) => k.name === name).map((k) => ({ name, from: "superqode" as const, ...(k.place && { place: k.place }) })),
      ...(gh && forGitHub.includes(name) ? [{ name, from: "gh" as const }] : []),
    ]);
  }

  async read({ name, from, place }: FoundKey): Promise<string> {
    const value = from === "shell" ? (await this.#shell())[name] : from === "gh" ? await this.#gh() : await this.#keychain(place ? `${name}@${place}` : name);
    if (!value?.trim()) throw new Problem(`The value of ${name} is not there any more.`, 409);
    return value.trim();
  }

  async #gh(): Promise<string> {
    const { code, out } = await this.#run("gh", ["auth", "token"]);
    return code === 0 ? out.trim() : "";
  }

  #kept(): { name: string; place: string }[] {
    try {
      const { factory_secrets: all } = JSON.parse(readFileSync(this.#settings, "utf8")) as { factory_secrets?: unknown };
      return (Array.isArray(all) ? all : []).map(String).map((key) => {
        const at = key.indexOf("@");
        return at < 0 ? { name: key, place: "" } : { name: key.slice(0, at), place: key.slice(at + 1) };
      });
    } catch {
      return [];
    }
  }

  async #keychain(key: string): Promise<string> {
    const entry = `factory:${key}`;
    // The keychain can ask the person to unlock it, which takes a while.
    const minute = 60_000;
    let last: Ran = { code: 127, out: "", err: "" };
    const python = pythonOf("superqode-web");
    if (python) last = await this.#run(python, ["-I", "-c", READ, entry], undefined, minute);
    if (last.code !== 0) {
      const other = process.platform === "darwin" ? ["security", "find-generic-password", "-w", "-s", "superqode-web", "-a", entry] : ["secret-tool", "lookup", "service", "superqode-web", "username", entry];
      const second = await this.#run(other[0] ?? "", other.slice(1), undefined, minute);
      if (second.code !== 127) last = second;
    }
    if (last.code !== 0) throw new Problem(`The system's keychain did not give the value. ${last.err.trim().split("\n").at(-1) ?? ""}`.trim(), 502);
    return last.out;
  }
}

/** The Python that a command was installed with. */
function pythonOf(command: string): string | undefined {
  for (const folder of [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local/bin")]) {
    try {
      return realpathSync(dirname(realpathSync(join(folder, command)))) + "/python";
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

/** The environment of a new terminal. The app is a service, which does not get what a shell's own files set. */
export function shellEnv(shell = process.env.SHELL || userInfo().shell || "/bin/sh", timeout = 10_000): Promise<Env> {
  return new Promise((done) => {
    // As a terminal gets it: the files of the login first, and then those of each interactive shell.
    const command = `exec '${shell.replaceAll("'", "'\\''")}' -ic 'printf "%s\\0" ${MARK}; env -0'`;
    // In a session of its own, a shell with commands to type cannot take over the terminal the app may run in.
    const child = spawn(shell, ["-lc", command], { cwd: homedir(), detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const parts: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => parts.push(d));
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // It has ended already.
      }
    };
    const finish = () => {
      clearTimeout(timer);
      stop();
      const [, text = ""] = Buffer.concat(parts).toString("utf8").split(`${MARK}\0`);
      done(
        Object.fromEntries(
          text.split("\0").flatMap((line) => {
            const at = line.indexOf("=");
            return at > 0 ? [[line.slice(0, at), line.slice(at + 1)]] : [];
          }),
        ),
      );
    };
    const timer = setTimeout(finish, timeout);
    child.on("exit", () => setTimeout(finish, 50));
    child.on("error", finish);
  });
}
