import { createHash, randomBytes, randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import type { Device, RemoteView, Trouble, Way } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import { type Ran, run } from "./run.ts";
import type { SavedDevice, Store } from "./store.ts";

/** A way that could not be opened, with what helps. */
export class WayProblem extends Problem {
  readonly trouble: Trouble;
  constructor(error: string, more: Omit<Trouble, "error"> = {}) {
    super(error, 409);
    this.trouble = { error, ...more };
  }
}

const hash = (secret: string) => createHash("sha256").update(secret).digest("base64url");
const MINUTES = 60_000;
/** Tailscale's usual ports for web pages. Another program of the person may hold the first. */
const PORTS = [443, 8443, 10_000];
const TEAM = /^[a-z0-9-]+\.cloudflareaccess\.com$/;

type Json = Record<string, unknown>;
type Serving = { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>; Foreground?: Record<string, Serving> };

/**
 * Lets the person's other devices in. The app itself listens only on this computer: Tailscale
 * or Cloudflare brings a request here, and every device needs a sign-in of its own besides.
 */
export class Remote {
  readonly #store: Store;
  readonly #port: number;
  readonly #changed: () => void;
  readonly #run: typeof run;
  readonly #fetch: typeof fetch;
  /** Codes that sign one device in, until when. */
  readonly #codes = new Map<string, { way: Way; until: number }>();
  #keys?: { team: string; get: JWTVerifyGetKey };

  constructor(store: Store, port: number, changed: () => void, outside: { run?: typeof run; fetch?: typeof fetch; keys?: JWTVerifyGetKey } = {}) {
    this.#store = store;
    this.#port = port;
    this.#changed = changed;
    this.#run = outside.run ?? run;
    this.#fetch = outside.fetch ?? fetch;
    if (outside.keys) this.#keys = { team: "", get: outside.keys };
  }

  get listens(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  view(here: string | null): Omit<RemoteView, "pushKey"> {
    const { tailscale, cloudflare } = this.#store.data.remote;
    return {
      local: here === null,
      ...(tailscale && { tailscale: { address: `https://${tailscale.host}` } }),
      ...(cloudflare && { cloudflare: { address: `https://${cloudflare.host}`, emails: cloudflare.emails } }),
      devices: this.#store.data.devices.map((d): Device => ({ id: d.id, name: d.name, way: d.way, seenAt: d.seenAt, alerts: !!d.push, here: d.id === here })),
      listens: this.listens,
    };
  }

  // --- What the guard asks

  /** Through which way a request came, by the name it asked for. Null when it may not come at all. */
  async way(host: string, header: (name: string) => string | undefined): Promise<Way | null> {
    const { tailscale, cloudflare } = this.#store.data.remote;
    // Funnel would make the address open to everyone.
    if (tailscale && host === tailscale.host) return header("tailscale-funnel-request") === undefined ? "tailscale" : null;
    if (cloudflare && host === cloudflare.host) return (await this.#knows(header("cf-access-jwt-assertion"))) ? "cloudflare" : null;
    return null;
  }

  /** The device that this secret signs in, if it came the way it was signed in for. */
  device(secret: string, way: Way): string | null {
    const found = secret ? this.#store.data.devices.find((d) => d.way === way && d.hash === hash(secret)) : undefined;
    if (!found) return null;
    // Written now and then, not with every request.
    if (Date.now() - Date.parse(found.seenAt) > 5 * MINUTES) this.#update(found.id, { seenAt: new Date().toISOString() });
    return found.id;
  }

  isSignedIn = (device: string): boolean => this.#store.data.devices.some((d) => d.id === device);

  /** Turns a code into a sign-in for one device. A code works once. */
  signIn(code: string, way: Way, agent: string): string | null {
    const known = this.#codes.get(hash(code));
    if (!known || known.way !== way || known.until < Date.now()) return null;
    this.#codes.delete(hash(code));
    const secret = randomBytes(32).toString("base64url");
    const now = new Date().toISOString();
    this.#store.update((d) => void d.devices.push({ id: randomUUID(), name: deviceName(agent), way, hash: hash(secret), seenAt: now }));
    this.#changed();
    return secret;
  }

  // --- What the settings do

  /** The address that signs one device in. */
  invite(way: Way): { address: string; minutes: number } {
    const host = this.#store.data.remote[way]?.host;
    if (!host) throw new Problem("Turn this way on first.", 409);
    for (const [key, { until }] of this.#codes) if (until < Date.now()) this.#codes.delete(key);
    const code = randomBytes(18).toString("base64url");
    this.#codes.set(hash(code), { way, until: Date.now() + 10 * MINUTES });
    return { address: `https://${host}/sign-in?code=${code}`, minutes: 10 };
  }

  signOut(device: string): void {
    this.#store.update((d) => void (d.devices = d.devices.filter((x) => x.id !== device)));
    this.#changed();
  }

  setPush(device: string, push: SavedDevice["push"]): void {
    this.#update(device, { push });
    this.#changed();
  }

  async turnOff(way: Way): Promise<void> {
    const before = this.#store.data.remote.tailscale;
    // Refused first, so that nothing depends on what Tailscale answers.
    this.#store.update((d) => {
      delete d.remote[way];
      d.devices = d.devices.filter((x) => x.way !== way);
    });
    for (const [key, code] of this.#codes) if (code.way === way) this.#codes.delete(key);
    this.#changed();
    if (way !== "tailscale" || !before) return;
    const port = before.host.split(":")[1] ?? "443";
    // The person may have given the port to something else since.
    if (target(await this.#read("serve", "status"), withPort(before.host)) === before.target) await this.#run("tailscale", ["serve", `--https=${port}`, "off"]);
  }

  async turnOnTailscale(): Promise<void> {
    const status = await this.#started();
    const self = (status.Self ?? {}) as { DNSName?: string };
    const name = (self.DNSName ?? "").replace(/\.$/, "").toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name))
      throw new WayProblem("This computer has no name in your Tailscale network. Turn on MagicDNS, then try again.", { link: "https://login.tailscale.com/admin/dns" });

    const serving = await this.#read("serve", "status");
    const before = this.#store.data.remote.tailscale;
    // An address that already leads here, or did when the app listened elsewhere, is used again.
    const mine = (port: number) => [this.listens, before?.target].includes(target(serving, `${name}:${port}`) ?? undefined);
    const port = PORTS.find(mine) ?? PORTS.find((p) => target(serving, `${name}:${p}`) === null);
    if (!port) throw new WayProblem("Other programs already use Tailscale's ports for web pages on this computer. Turn one of them off, then try again.");
    const at = `${name}:${port}`;
    if (target(serving, at) !== this.listens) {
      const done = await this.#run("tailscale", ["serve", "--bg", `--https=${port}`, this.listens], undefined, 25_000);
      if (done.code !== 0 || target(await this.#read("serve", "status"), at) !== this.listens) throw explain(done, "Tailscale did not open the address. Try again.");
    }
    this.#store.update((d) => void (d.remote.tailscale = { host: port === 443 ? name : at, target: this.listens }));
    this.#changed();
  }

  /** Takes an address that a Cloudflare tunnel brings here, only when Cloudflare asks there who one is. */
  async turnOnCloudflare(address: string, emails: string[]): Promise<void> {
    const host = address.trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/.*$/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) throw new Problem("Write the address as it is in Cloudflare, such as factory.example.com.");
    const allowed = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
    if (!allowed.length || allowed.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) throw new Problem("Write the email addresses that may sign in, with commas between them.");
    let answer: Response;
    try {
      answer = await this.#fetch(`https://${host}/`, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new WayProblem(`${host} could not be reached. Add it to your tunnel in Cloudflare, leading to ${this.listens}, then try again. A new address can take a few minutes.`);
    }
    const page = parse(answer.headers.get("location"));
    const audience = page?.searchParams.get("kid") ?? "";
    if (answer.status < 300 || answer.status > 399 || page?.protocol !== "https:" || !TEAM.test(page.host) || !page.pathname.startsWith("/cdn-cgi/access/login") || !/^[0-9a-f]{32,128}$/.test(audience))
      throw new WayProblem(`Cloudflare does not ask for a sign-in at ${host}, so anyone could open it. Add an Access application for this address that allows only the people you trust, then try again.`, {
        link: "https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/",
      });
    const team = page.host;
    this.#store.update((d) => void (d.remote.cloudflare = { host, team, audience, emails: allowed }));
    this.#changed();
  }

  // ---

  /** Whether Cloudflare says, signed for this application, that one of the allowed people is there. */
  async #knows(token: string | undefined): Promise<boolean> {
    const cloudflare = this.#store.data.remote.cloudflare;
    if (!token || !cloudflare) return false;
    const { team, audience, emails } = cloudflare;
    if (!this.#keys || (this.#keys.team && this.#keys.team !== team)) this.#keys = { team, get: createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`)) };
    try {
      const { payload } = await jwtVerify(token, this.#keys.get, { issuer: `https://${team}`, audience, algorithms: ["RS256"], requiredClaims: ["exp"] });
      return typeof payload.email === "string" && emails.includes(payload.email.toLowerCase());
    } catch {
      return false;
    }
  }

  async #read(...args: string[]): Promise<Json> {
    const { out } = await this.#run("tailscale", [...args, "--json"], undefined, 5_000);
    try {
      return JSON.parse(out) ?? {};
    } catch {
      return {};
    }
  }

  async #started(): Promise<Json> {
    if ((await this.#run("tailscale", ["version"])).code === 127)
      throw new WayProblem("Install Tailscale on this computer and on your phone, and sign in to the same account on both.", { link: "https://tailscale.com/download" });
    const status = await this.#read("status");
    switch (status.BackendState) {
      case "Running":
        return status;
      case "NeedsLogin":
        throw new WayProblem("Sign in to Tailscale on this computer, then try again.", { command: "sudo tailscale up" });
      case "NeedsMachineAuth":
        throw new WayProblem("An administrator of your Tailscale network must approve this computer first.");
      case "Stopped":
        throw new WayProblem("Tailscale is switched off on this computer. Turn it on, then try again.", { command: "sudo tailscale up" });
      default:
        throw new WayProblem("Tailscale is not running. Start it, then try again.", { command: "sudo systemctl start tailscaled" });
    }
  }

  #update(id: string, change: Partial<SavedDevice>): void {
    this.#store.update((d) => {
      const device = d.devices.find((x) => x.id === id);
      if (device) Object.assign(device, change);
    });
  }
}

const withPort = (host: string) => (host.includes(":") ? host : `${host}:443`);

/** Where an address of Tailscale leads now: null for nowhere, empty for something that is not a web server. */
function target(serving: Serving, at: string): string | null {
  // A `serve` that runs in a terminal keeps its settings apart.
  for (const config of [serving, ...Object.values(serving.Foreground ?? {})]) {
    const web = config.Web?.[at];
    if (web) return web.Handlers?.["/"]?.Proxy ?? "";
    if (config.TCP?.[at.split(":")[1] ?? ""]) return "";
  }
  return null;
}

function explain(ran: Ran, otherwise: string): WayProblem {
  const said = `${ran.out}\n${ran.err}`;
  const page = /https:\/\/login\.tailscale\.com\/[\w/?=&.%-]+/.exec(said)?.[0];
  if (page) return new WayProblem("Tailscale needs your permission first. Open its page, allow it, then try again.", { link: page });
  if (/access denied|operator|permission denied/i.test(said))
    return new WayProblem("Tailscale lets only an administrator change this. Run this once in a terminal, then try again.", { command: `sudo tailscale set --operator=${userInfo().username}` });
  return new WayProblem(otherwise);
}

function parse(url: string | null): URL | null {
  try {
    return new URL(url ?? "");
  } catch {
    return null;
  }
}

/** "iPhone, Safari", from what a browser says of itself. */
export function deviceName(agent: string): string {
  const on = [/iPhone/, /iPad/, /Android/, /Macintosh/, /Windows/, /CrOS/, /Linux/].find((r) => r.test(agent))?.source;
  const names: Record<string, string> = { Macintosh: "Mac", CrOS: "Chromebook" };
  const browser = /Edg/.test(agent) ? "Edge" : /Firefox|FxiOS/.test(agent) ? "Firefox" : /SamsungBrowser/.test(agent) ? "Samsung Internet" : /Chrome|CriOS/.test(agent) ? "Chrome" : /Safari/.test(agent) ? "Safari" : "";
  return [on ? (names[on] ?? on) : "Another device", browser].filter(Boolean).join(", ");
}
