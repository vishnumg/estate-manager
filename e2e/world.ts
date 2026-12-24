import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createWebServer, request, type Server as WebServer } from "node:http";
import { createServer as createSecureServer, type Server } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { chromium, devices, test as base, type Page } from "@playwright/test";
import { startModel } from "./model.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
/** A folder with ofrd and stub-claude, as `cargo build --release` leaves them. */
export const OFR = process.env.OFR_BIN;

/** A computer of its own for each test: a home, projects, the app, and ofrd if asked for. */
export class World {
  readonly home = mkdtempSync(join(tmpdir(), "cc-e2e-"));
  readonly project = join(this.home, "star-atlas");
  readonly factory = join(this.home, "small");
  url = "";
  port = 0;
  model?: Awaited<ReturnType<typeof startModel>>;
  /** What ofrd takes for github.com. */
  readonly github = join(this.home, "github");
  /** What the app printed. */
  said = "";
  /** What the app gets when the person uses GitHub. */
  signedIn: Record<string, string> = {};
  #app?: ChildProcess;
  #ofrd?: ChildProcess;

  async begin(): Promise<void> {
    mkdirSync(this.project);
    cpSync(join(root, "e2e", "factory"), this.factory, { recursive: true });
    this.model = await startModel();
    this.port = await freePort();
    await this.startApp();
    this.url = `http://localhost:${this.port}`;
  }

  get key(): string {
    return readFileSync(join(this.home, ".local/share/estate-manager/key"), "utf8");
  }

  async startApp(): Promise<void> {
    this.#app = spawn("node", ["server/main.ts", "--port", String(this.port)], {
      cwd: root,
      env: {
        ...ownEnv(),
        HOME: this.home,
        OFR_SOCKET: join(this.home, "ofrd.sock"),
        ANTHROPIC_BASE_URL: this.model?.url,
        ANTHROPIC_API_KEY: "sk-ant-stand-in",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        NO_PROXY: "127.0.0.1,localhost",
        ...this.signedIn,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [this.#app.stdout, this.#app.stderr]) stream?.on("data", (d) => (this.said += d));
    await new Promise<void>((ready, no) => {
      this.#app?.stdout?.on("data", (d) => String(d).includes("is ready") && ready());
      this.#app?.on("exit", (code) => no(new Error(`The app ended with ${code}`)));
    });
  }
  savedByApp = () => readFileSync(join(this.home, ".local/share/estate-manager/state.json"), "utf8");
  stopApp = () => end(this.#app, "SIGTERM");

  /** As if ofrd had been off that long: its schedules were due that much earlier. */
  sleepForWeeks(weeks: number): void {
    const db = new DatabaseSync(join(this.home, "ofr", "ofr.db"));
    for (const row of db.prepare("SELECT rowid, body FROM schedules").all() as { rowid: number; body: string }[]) {
      const state = JSON.parse(row.body) as { next: string };
      state.next = new Date(Date.parse(state.next) - weeks * 7 * 24 * 3600_000).toISOString();
      db.prepare("UPDATE schedules SET body = ? WHERE rowid = ?").run(JSON.stringify(state), row.rowid);
    }
    db.close();
  }

  /** Puts a folder in a repository of the stand-in for GitHub, as a new commit. */
  pushToGitHub(repo: string, folder: string, from: string): void {
    const work = join(this.github, `${repo}.git`);
    const git = (...args: string[]) => execFileSync("git", ["-C", work, "-c", "user.name=Someone", "-c", "user.email=someone@example.com", ...args]);
    if (!existsSync(work)) {
      mkdirSync(work, { recursive: true });
      git("init", "-q", "-b", "main");
    }
    cpSync(from, join(work, folder), { recursive: true });
    git("add", "-A");
    git("commit", "-q", "-m", "Change");
  }

  /** Lets the app push to the stand-in for GitHub, and open pull requests there with a stand-in for gh. */
  async signInToGitHub(): Promise<void> {
    const bin = join(this.home, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh
case "$1 $2" in
  "pr create") printf '%s\\n' "$@" >> ${this.home}/pulls; echo https://github.com/ann/factories/pull/$(grep -c '^create$' ${this.home}/pulls);;
  "pr diff") cat ${this.home}/pull.diff;;
  "pr merge") echo "$@" >> ${this.home}/merged; sed -i s/OPEN/MERGED/ ${this.home}/pull.json;;
  "pr view") if [ -f ${this.home}/pull.json ]; then cat ${this.home}/pull.json; exit; fi; case "$*" in *title*) exit 1;; esac; cat ${this.home}/pull-state 2>/dev/null || echo OPEN;;
  *) exit 1;;
esac
`,
      { mode: 0o755 },
    );
    const config = join(this.home, "app-gitconfig");
    writeFileSync(config, `[user]\n  name = Ann\n  email = ann@example.com\n[url "file://${this.github}/"]\n  insteadOf = https://github.com/\n`);
    this.signedIn = { GIT_CONFIG_GLOBAL: config, PATH: `${bin}:${process.env.PATH}` };
    await this.stopApp();
    await this.startApp();
  }
  #forge?: WebServer;
  #image = "";
  /** An image with Python and Git, for which github.com is the stand-in. */
  async imageWithGitHub(): Promise<string> {
    const backend = join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "git-http-backend");
    this.#forge = createWebServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://forge");
      const git = spawn(backend, {
        env: {
          PATH: process.env.PATH,
          GIT_PROJECT_ROOT: this.github,
          GIT_HTTP_EXPORT_ALL: "1",
          REQUEST_METHOD: req.method,
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers["content-type"] ?? "",
          HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
          GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
        },
        stdio: ["pipe", "pipe", "ignore"],
      });
      req.pipe(git.stdin);
      const parts: Buffer[] = [];
      git.stdout.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
        const all = Buffer.concat(parts);
        const end = all.indexOf("\r\n\r\n");
        const headers = Object.fromEntries(all.subarray(0, end).toString().split("\r\n").map((l) => l.split(/: (.*)/s).slice(0, 2)));
        res.writeHead(Number.parseInt(headers.Status ?? "200", 10), headers).end(all.subarray(end + 4));
      });
    });
    await new Promise<void>((r) => this.#forge?.listen(0, "0.0.0.0", r));
    const { port } = this.#forge.address() as { port: number };
    this.#image = `estate-manager-e2e:${port}`;
    const file = `FROM python:3.13-trixie\nRUN git config --system url."http://host.docker.internal:${port}/".insteadOf https://github.com/\n`;
    execFileSync("docker", ["build", "--quiet", "--tag", this.#image, "-"], { input: file, stdio: ["pipe", "ignore", "ignore"] });
    return this.#image;
  }
  /** The pull request of an improvement round, as gh tells of it. */
  openPull(title: string, body: string, commit: string, diff: string): void {
    writeFileSync(join(this.home, "pull.json"), JSON.stringify({ title, body, state: "OPEN", headRefOid: commit }));
    writeFileSync(join(this.home, "pull.diff"), diff);
  }
  merged = () => readFileSync(join(this.home, "merged"), "utf8");
  /** What ofrd says, for what no screen shows. */
  ofr = <T>(path: string) =>
    new Promise<T>((done, no) => {
      request({ socketPath: join(this.home, "ofrd.sock"), path: `/v1${path}` }, (r) => {
        let text = "";
        r.on("data", (d) => (text += d)).on("end", () => done(JSON.parse(text) as T));
      }).on("error", no).end();
    });
  /** Merges what was pushed last, as its owner would on GitHub. */
  mergeOnGitHub(repo: string): void {
    const git = (...args: string[]) => execFileSync("git", ["-C", join(this.github, `${repo}.git`), "-c", "user.name=Ann", "-c", "user.email=ann@example.com", ...args], { encoding: "utf8" });
    const newest = git("for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads/factory-*").split("\n")[0] ?? "";
    git("merge", "--quiet", "--no-edit", newest);
    git("branch", "--quiet", "-D", newest);
    writeFileSync(join(this.home, "pull-state"), "MERGED");
  }
  pulls = () => readFileSync(join(this.home, "pulls"), "utf8");

  /** Stand-ins for the programs that make ofrd a service. A restart is only written down, in `restarts`. */
  async installService(): Promise<void> {
    const bin = join(this.home, "services");
    mkdirSync(bin);
    writeFileSync(join(bin, "journalctl"), "#!/bin/sh\necho 'ofrd: listening on its socket'\n", { mode: 0o755 });
    writeFileSync(
      join(bin, "systemctl"),
      `#!/bin/sh
case "$*" in
  *show*) echo LoadState=loaded; echo UnitFileState=enabled; echo "ExecStart={ path=x ; argv[]=${OFR}/ofrd --config ${this.home}/ofrd.toml ; }"; echo "EnvironmentFiles=${this.home}/ofrd.env (ignore_errors=yes)";;
  *restart*) echo again >> ${this.home}/restarts;;
esac
`,
      { mode: 0o755 },
    );
    this.signedIn = { ...this.signedIn, PATH: `${bin}:${this.signedIn.PATH ?? process.env.PATH}` };
    await this.stopApp();
    await this.startApp();
  }

  /** The name of this computer in the stand-in for a Tailscale network. */
  readonly tailnet = "desk.tail1234.ts.net";
  #gate?: Server;
  /** Installs a stand-in for tailscale, whose address leads to the app like the real one's. */
  async installTailscale(): Promise<void> {
    const bin = join(this.home, "tailnet");
    mkdirSync(bin);
    const says = join(bin, "serving.json");
    writeFileSync(says, "{}");
    writeFileSync(
      join(bin, "tailscale"),
      `#!/bin/sh
case "$*" in
  version) echo 1;;
  "status --json") echo '{"BackendState":"Running","Self":{"DNSName":"${this.tailnet}."}}';;
  "serve status --json") cat ${says};;
  *off) echo '{}' > ${says};;
  *) printf '{"Web":{"${this.tailnet}:443":{"Handlers":{"/":{"Proxy":"%s"}}}}}' "$4" > ${says};;
esac
`,
      { mode: 0o755 },
    );
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${this.tailnet}`, "-keyout", join(bin, "key"), "-out", join(bin, "cert")], { stdio: "ignore" });
    this.#gate = createSecureServer({ key: readFileSync(join(bin, "key")), cert: readFileSync(join(bin, "cert")) }, (req, res) => {
      const on = request({ host: "127.0.0.1", port: this.port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
        answer.pipe(res);
      });
      on.on("error", () => res.destroy());
      res.on("close", () => on.destroy());
      req.pipe(on);
    });
    await new Promise<void>((r) => this.#gate?.listen(0, "127.0.0.1", r));
    this.signedIn = { ...this.signedIn, PATH: `${bin}:${this.signedIn.PATH ?? process.env.PATH}` };
    await this.stopApp();
    await this.startApp();
  }
  /** A phone in that network. */
  async phone(use: (page: Page) => Promise<void>): Promise<void> {
    const { port } = this.#gate?.address() as { port: number };
    const browser = await chromium.launch({ executablePath: process.env.CHROME, args: [`--host-resolver-rules=MAP ${this.tailnet} 127.0.0.1:${port}`, "--no-proxy-server"] });
    try {
      const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"] ?? {};
      await use(await (await browser.newContext({ ...pixel, ignoreHTTPSErrors: true })).newPage());
    } finally {
      await browser.close();
    }
  }

  async startOfrd(): Promise<void> {
    const socket = join(this.home, "ofrd.sock");
    const config = join(this.home, "ofrd.toml");
    writeFileSync(
      config,
      [`socket = "${socket}"`, `data_dir = "${this.home}/ofr"`, `claude_path = "${OFR}/stub-claude"`, `default_image = "ubuntu:24.04"`, "min_free_disk_gb = 0"].join("\n"),
    );
    const gitconfig = join(this.home, "gitconfig");
    writeFileSync(gitconfig, `[url "file://${this.github}/"]\n  insteadOf = https://github.com/\n`);
    this.#ofrd = spawn(join(OFR ?? "", "ofrd"), ["--config", config], {
      env: {
        ...ownEnv(),
        GIT_CONFIG_GLOBAL: gitconfig,
        CLAUDE_CODE_OAUTH_TOKEN: "stub-login", RUST_LOG: "error",
      },
      stdio: "ignore",
    });
    for (let i = 0; i < 100; i++) {
      const up = await new Promise((r) => request({ socketPath: socket, path: "/v1/version" }, (x) => r((x.resume(), true))).on("error", () => r(false)).end());
      if (up) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("ofrd did not start");
  }
  /** As when the computer loses power. */
  killOfrd = () => end(this.#ofrd, "SIGKILL");

  async finish(): Promise<void> {
    await Promise.all([this.stopApp(), end(this.#ofrd, "SIGTERM")]);
    this.#gate?.close();
    this.#forge?.close();
    if (this.#image) execFileSync("docker", ["rmi", "--force", this.#image], { stdio: "ignore" });
    this.#gate?.closeAllConnections();
    this.model?.server.close();
    this.model?.server.closeAllConnections();
    rmSync(this.home, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** The person's own Claude and GitHub sign-ins must not leak into a test. */
const ownEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|GH_|GITHUB_|XDG_)/.test(k)));

async function end(child: ChildProcess | undefined, signal: NodeJS.Signals): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((r) => child.once("exit", r));
  child.kill(signal);
  await gone;
}

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

export const test = base.extend<{ world: World }>({
  world: async ({ page }, use) => {
    const world = new World();
    await world.begin();
    const faults: string[] = [];
    page.on("pageerror", (e) => faults.push(String(e)));
    await page.goto(`${world.url}/?key=${world.key}`);
    await use(world);
    await world.finish();
    base.expect(faults).toEqual([]);
  },
});
export { expect } from "@playwright/test";
