import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "smol-toml";
import type { Container, RuntimeDefaults, RuntimeView } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import type { Ofr } from "./ofr.ts";
import { run as runProgram } from "./run.ts";

/** What ofrd does when its settings file says nothing. */
const UNSET: RuntimeDefaults = { sleepMinutes: 30, endDays: 7, vcpus: 2, memoryGb: 4, freeDiskGb: 10, runsAtOnce: 3, silenceHours: 2 };
const PLAIN = {
  sleepMinutes: "conversation_sleep_minutes",
  endDays: "conversation_end_days",
  freeDiskGb: "min_free_disk_gb",
  runsAtOnce: "runs_at_once",
  silenceHours: "turn_silence_hours",
} as const;

type Toml = Record<string, unknown>;

export function readDefaults(text: string): RuntimeDefaults {
  const file = parse(text) as Toml;
  const shape = (file.default_shape ?? {}) as Toml;
  const found = { ...UNSET };
  const take = (to: keyof RuntimeDefaults, value: unknown) => {
    if (typeof value === "number") found[to] = value;
  };
  for (const [to, name] of Object.entries(PLAIN)) take(to as keyof RuntimeDefaults, file[name]);
  take("vcpus", shape.vcpus);
  take("memoryGb", shape.memory_gb);
  return found;
}

/** Changes only what differs and leaves the rest of the file, comments included, as a person wrote it. */
export function writeDefaults(text: string, wanted: RuntimeDefaults): string {
  const now = readDefaults(text);
  const lines = text ? text.replace(/\n$/, "").split("\n") : [];
  const tables = lines.findIndex((l) => /^\s*\[/.test(l));
  const head = tables < 0 ? lines : lines.slice(0, tables);
  const rest = tables < 0 ? [] : lines.slice(tables);
  const set = (part: string[], name: string, value: string) => {
    const at = part.findIndex((l) => new RegExp(`^\\s*${name}\\s*=`).test(l));
    const comment = at < 0 ? "" : (/\s+#.*$/.exec(part[at] ?? "")?.[0] ?? "");
    if (at >= 0) part[at] = `${name} = ${value}${comment}`;
    else part.splice(part.findLastIndex((l) => l.trim()) + 1, 0, `${name} = ${value}`);
  };
  for (const [from, name] of Object.entries(PLAIN)) {
    const key = from as keyof typeof PLAIN;
    if (wanted[key] !== now[key]) set(head, name, String(wanted[key]));
  }
  if (wanted.vcpus !== now.vcpus || wanted.memoryGb !== now.memoryGb) {
    const table = rest.findIndex((l) => /^\s*\[default_shape\]/.test(l));
    if (table < 0) set(head, "default_shape", `{ vcpus = ${wanted.vcpus}, memory_gb = ${wanted.memoryGb} }`);
    else {
      const next = rest.findIndex((l, i) => i > table && /^\s*\[/.test(l));
      const part = rest.splice(table, (next < 0 ? rest.length : next) - table);
      set(part, "vcpus", String(wanted.vcpus));
      set(part, "memory_gb", String(wanted.memoryGb));
      rest.splice(table, 0, ...part);
    }
  }
  return `${[...head, ...rest].join("\n")}\n`;
}

type Service = { ofrd: string; config: string; startsItself: boolean };

/** ofrd as a program on this computer: its service, its log and its settings file. */
export class Runtime {
  readonly #ofr: Ofr;
  readonly #run: typeof runProgram;
  readonly #waitMs: number;
  constructor(ofr: Ofr, { run = runProgram, waitMs = 30_000 }: { run?: typeof runProgram; waitMs?: number } = {}) {
    this.#ofr = ofr;
    this.#run = run;
    this.#waitMs = waitMs;
  }

  /** The service that `ofrd-service install` made, or null when ofrd is started in another way. */
  async #service(): Promise<Service | null> {
    const { code, out } = await this.#run("systemctl", ["--user", "show", "ofrd.service", "-p", "LoadState,UnitFileState,ExecStart"]);
    if (code !== 0 || !/^LoadState=loaded$/m.test(out)) return null;
    const [, line] = /argv\[\]=(.*?) ;/.exec(out) ?? [];
    if (!line) return null;
    const [ofrd = "", config] = line.split(" --config ");
    const home = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    return { ofrd, config: config ?? join(home, "ofr", "ofrd.toml"), startsItself: /^UnitFileState=enabled$/m.test(out) };
  }

  async view(): Promise<RuntimeView> {
    const [service, version, sandboxes] = await Promise.all([
      this.#service(),
      this.#ofr.get<{ version: string; specVersion: string }>("/version").catch(() => null),
      this.#ofr.get<Sandbox[]>("/sandboxes").catch(() => null),
    ]);
    let defaults: RuntimeDefaults | null = null;
    let problem = "";
    if (service) {
      try {
        defaults = readDefaults(read(service.config));
      } catch {
        problem = `The settings file could not be read. Look at ${service.config}.`;
      }
    }
    return {
      ...(version && { version: version.version, spec: version.specVersion }),
      isService: service !== null,
      startsItself: service?.startsItself ?? false,
      containers: sandboxes && perWorkstream(sandboxes),
      defaults,
      ...(problem && { problem }),
    };
  }

  async log(): Promise<string> {
    if (!(await this.#service())) throw new Problem("The runtime is not a service here, so its log is where it was started.", 409);
    const { code, out, err } = await this.#run("journalctl", ["--user", "-u", "ofrd", "-n", "300", "--no-pager", "-o", "short-iso"]);
    if (code !== 0) throw new Problem(`The log could not be read. ${err.trim()}`.trim(), 502);
    return out;
  }

  /** Takes effect when ofrd starts again. ofrd looks at the file first, because it does not start with one it does not understand. */
  async setDefaults(wanted: RuntimeDefaults): Promise<void> {
    const service = await this.#service();
    if (!service) throw new Problem("The runtime is not a service here, so the app does not know its settings file.", 409);
    const before = read(service.config);
    const after = writeDefaults(before, wanted);
    if (JSON.stringify(readDefaults(after)) !== JSON.stringify(wanted)) throw new Problem(`These settings could not be changed safely. Change them by hand in ${service.config}.`, 409);
    if (after === before || (!before && after === "\n")) return;
    const dir = mkdtempSync(join(tmpdir(), "ofrd-check-"));
    try {
      const file = join(dir, "ofrd.toml");
      writeFileSync(file, after, { mode: 0o600 });
      const { code, err } = await this.#run(service.ofrd, ["check-config", "--config", file]);
      const [, unknown] = /unknown field `(\w+)`/.exec(err) ?? [];
      if (unknown) throw new Problem(`This version of the runtime does not know ${unknown} yet. Update it with ./install.sh, then try again.`, 409);
      if (code !== 0) throw new Problem(`The runtime does not take these settings: ${err.trim().split("\n").at(-1) ?? ""}`, 409);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    mkdirSync(dirname(service.config), { recursive: true });
    writeFileSync(`${service.config}.new`, after, { mode: 0o600 });
    renameSync(`${service.config}.new`, service.config);
  }

  async restart(): Promise<void> {
    if (!(await this.#service())) throw new Problem("The runtime is not a service here. Restart it where it was started.", 409);
    const { code, err } = await this.#run("systemctl", ["--user", "restart", "ofrd.service"], undefined, 60_000);
    if (code !== 0) throw new Problem(`It did not start again. ${err.trim()}`.trim(), 502);
    const until = Date.now() + this.#waitMs;
    while (Date.now() < until) {
      const up = await this.#ofr.get("/version").then(() => true, () => false);
      if (up) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Problem("It was started, but does not answer yet. The log says why.", 502);
  }
}

const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");

type Sandbox = { id: string; task: string; run: string; running: boolean; sizeBytes?: number };
function perWorkstream(all: Sandbox[]): Container[] {
  const found = new Map<string, Container>();
  for (const s of all) {
    const c = found.get(s.task) ?? { work: s.task, count: 0, isAwake: false };
    c.count++;
    c.isAwake ||= s.running;
    if (s.sizeBytes !== undefined) c.bytes = (c.bytes ?? 0) + s.sizeBytes;
    found.set(s.task, c);
  }
  return [...found.values()].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
}
