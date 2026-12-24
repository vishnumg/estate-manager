import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, test } from "vitest";
import { type AppState, type Thread, type Workstream } from "../shared/types.ts";
import { guard, type Guarded } from "./guard.ts";
import { Push, type Send } from "./push.ts";
import { deviceName, Remote, WayProblem } from "./remote.ts";
import { openStore } from "./store.ts";

const temp = () => mkdtempSync(join(tmpdir(), "remote-"));
const HOST = "desk.tail1234.ts.net";

/** Tailscale as far as the app uses it. */
function tailscale(state = "Running", web: Record<string, string> = {}) {
  const calls: string[] = [];
  const run = async (program: string, args: string[]) => {
    expect(program).toBe("tailscale");
    const line = args.join(" ");
    calls.push(line);
    const answer = (value: unknown) => ({ code: 0, out: JSON.stringify(value), err: "" });
    if (line === "version") return { code: 0, out: "1", err: "" };
    if (line === "status --json") return answer({ BackendState: state, Self: { DNSName: `${HOST}.` } });
    if (line === "serve status --json") return answer({ Web: Object.fromEntries(Object.entries(web).map(([at, to]) => [at, { Handlers: { "/": { Proxy: to } } }])) });
    const [, port, to] = /--https=(\d+) (\S+)$/.exec(line) ?? [];
    if (to === "off") delete web[`${HOST}:${port}`];
    else web[`${HOST}:${port}`] = to as string;
    return { code: 0, out: "", err: "" };
  };
  return { run, calls, web };
}

function world(outside: ConstructorParameters<typeof Remote>[3] = { run: tailscale().run }) {
  const store = openStore(temp());
  const remote = new Remote(store, 8790, () => {}, outside);
  const app = new Hono<Guarded>();
  app.use(guard("local-key", remote));
  app.all("*", (c) => c.text(`in as ${c.get("device") ?? "this computer"}`));
  const call = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    app.request(`http://127.0.0.1:8790${path}`, { ...init, headers: { host: HOST, ...headers } });
  const signIn = async (address: string, headers: Record<string, string> = {}) => {
    const host = headers.host ?? HOST;
    const body = new URLSearchParams({ code: new URL(address).searchParams.get("code") ?? "" });
    const answer = await call("/sign-in", { origin: `https://${host}`, "user-agent": "iPhone Safari", ...headers }, { method: "POST", body });
    return { status: answer.status, cookie: answer.headers.get("set-cookie")?.split(";")[0] ?? "", set: answer.headers.get("set-cookie") ?? "" };
  };
  return { store, remote, call, signIn };
}

test("over Tailscale only a device that was signed in gets in", async () => {
  const { remote, call, signIn } = world();
  expect((await call("/")).status).toBe(403);
  await remote.turnOnTailscale();
  expect((await call("/")).status).toBe(401);
  expect((await call("/", { cookie: "estate-manager-443=local-key" })).status).toBe(401);
  expect((await call("/?key=local-key")).status).toBe(401);

  const { address } = remote.invite("tailscale");
  expect(address).toMatch(`https://${HOST}/sign-in?code=`);
  // Looking at the page does not use the code.
  expect(await (await call(new URL(address).pathname + new URL(address).search)).text()).toContain("Sign in</button>");
  const { status, cookie, set } = await signIn(address);
  expect(status).toBe(303);
  expect(set).toMatch(/^__Host-estate-manager=.*HttpOnly.*Secure/);
  expect((await signIn(address)).status).toBe(401);

  const inside = await call("/", { cookie });
  expect(await inside.text()).toMatch(/^in as [\w-]{36}$/);
  expect((await call("/", { cookie, "tailscale-funnel-request": "?1" })).status).toBe(403);
  const post = (origin: string) => call("/api", { cookie, origin }, { method: "POST" });
  expect((await post(`https://${HOST}`)).status).toBe(200);
  expect((await post("https://evil.example")).status).toBe(403);
  // Its cookie is of no use for the computer's own address.
  expect((await call("/", { cookie, host: "127.0.0.1:8790" })).status).toBe(401);

  const [device] = remote.view(null).devices;
  expect(device).toMatchObject({ name: "iPhone, Safari", way: "tailscale" });
  remote.signOut(device?.id ?? "");
  expect((await call("/", { cookie })).status).toBe(401);
});

test("the store keeps no secret of a device", async () => {
  const { store, remote, signIn } = world();
  await remote.turnOnTailscale();
  const { cookie } = await signIn(remote.invite("tailscale").address);
  expect(JSON.stringify(store.data)).not.toContain(cookie.split("=")[1]);
});

test("turning Tailscale on and off leaves other programs' addresses alone", async () => {
  const t = tailscale("Running", { [`${HOST}:443`]: "http://127.0.0.1:3000" });
  const { remote, call } = world({ run: t.run });
  await remote.turnOnTailscale();
  expect(remote.view(null).tailscale?.address).toBe(`https://${HOST}:8443`);
  expect((await call("/", { host: `${HOST}:8443` })).status).toBe(401);
  await remote.turnOff("tailscale");
  expect(t.web).toEqual({ [`${HOST}:443`]: "http://127.0.0.1:3000" });
  expect((await call("/", { host: `${HOST}:8443` })).status).toBe(403);
});

test("says what helps when Tailscale is not ready", async () => {
  const why = async (run: typeof import("./run.ts").run) => (await world({ run }).remote.turnOnTailscale().catch((e: WayProblem) => e.trouble)) as object;
  expect(await why(async () => ({ code: 127, out: "", err: "" }))).toMatchObject({ link: "https://tailscale.com/download" });
  expect(await why(tailscale("NeedsLogin").run)).toMatchObject({ command: "sudo tailscale up" });
  const refuses = (err: string) => {
    const t = tailscale();
    return why((program, args) => (args.includes("--bg") ? Promise.resolve({ code: 1, out: "", err }) : t.run(program, args)));
  };
  expect(await refuses("Access denied: serve config denied")).toMatchObject({ command: expect.stringContaining("--operator=") });
  expect(await refuses("Serve is not enabled. Visit https://login.tailscale.com/f/serve?node=abc")).toMatchObject({ link: "https://login.tailscale.com/f/serve?node=abc" });
});

test("over Cloudflare, its signed word about who one is counts too", async () => {
  const [ours, theirs] = await Promise.all([generateKeyPair("RS256"), generateKeyPair("RS256")]);
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(ours.publicKey)), alg: "RS256", kid: "a" }] });
  const audience = "ab".repeat(32);
  const host = "factory.example.com";
  let sends = `https://team.cloudflareaccess.com/cdn-cgi/access/login/${host}?kid=${audience}`;
  const { remote, call, signIn } = world({ keys, fetch: (async () => new Response(null, { status: 302, headers: { location: sends } })) as typeof fetch });
  await remote.turnOnCloudflare(`https://${host}/`, ["Ann@example.com"]);
  const token = (claims: object, { key = ours.privateKey, aud = audience, iss = "https://team.cloudflareaccess.com", exp = "1h" } = {}) =>
    new SignJWT({ ...claims }).setProtectedHeader({ alg: "RS256", kid: "a" }).setAudience(aud).setIssuer(iss).setExpirationTime(exp).sign(key);
  const as = async (jwt?: string) => (await call("/", { host, ...(jwt && { "cf-access-jwt-assertion": jwt }) })).status;
  expect(await as()).toBe(403);
  expect(await as("nonsense")).toBe(403);
  const ann = { email: "ann@example.com" };
  expect(await as(await token(ann))).toBe(401);
  expect(await as(await token({ email: "eve@example.com" }))).toBe(403);
  expect(await as(await token({}))).toBe(403);
  expect(await as(await token(ann, { key: theirs.privateKey }))).toBe(403);
  expect(await as(await token(ann, { aud: "other" }))).toBe(403);
  expect(await as(await token(ann, { iss: "https://other.cloudflareaccess.com" }))).toBe(403);
  expect(await as(await token(ann, { exp: "-1m" }))).toBe(403);

  const pass = { host, "cf-access-jwt-assertion": await token(ann) };
  const { cookie } = await signIn(remote.invite("cloudflare").address, pass);
  expect((await call("/", { ...pass, cookie })).status).toBe(200);
  expect((await call("/", { host, cookie })).status).toBe(403);

  // An address that anyone can open is not taken.
  for (const open of ["https://example.com/login", `https://evil.example/cdn-cgi/access/login?kid=${audience}`, ""]) {
    sends = open;
    await expect(remote.turnOnCloudflare(host, ["ann@example.com"])).rejects.toThrow("anyone could open it");
  }
});

test("names of devices", () => {
  expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605 Version/19.0 Mobile Safari/604")).toBe("iPhone, Safari");
  expect(deviceName("Mozilla/5.0 (Linux; Android 16) AppleWebKit/537 Chrome/140.0 Mobile Safari/537")).toBe("Android, Chrome");
  expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/140 Safari/537 Edg/140")).toBe("Mac, Edge");
  expect(deviceName("")).toBe("Another device");
});

test("alerts say what is new, once, unless it was dealt with at the computer", async () => {
  const dir = temp();
  const store = openStore(dir);
  const push = { endpoint: "https://push.example/1", keys: { p256dh: "a", auth: "b" } };
  store.update((d) => void d.devices.push({ id: "phone", name: "Phone", way: "tailscale", hash: "", seenAt: "", push }));
  const thread = (id: string, change: Partial<Thread>) => ({ id, project: "p", title: id, mode: "default", model: "", state: "working", updatedAt: "2026-01-01T00:00:00Z", ...change }) as Thread;
  const done = (id: string) => ({ id, project: "p", factory: "maps", title: id, state: "done", updatedAt: "2026-01-01T00:00:00Z", asks: [] }) as unknown as Workstream;
  let state = { threads: [], workstreams: [], tries: [], alerts: store.data.alerts, ofr: "down" } as unknown as AppState;
  const sent: { title: string; to: string }[] = [];
  let send: Send = async (_, text) => void sent.push(JSON.parse(text));
  const alerts = new Push(store, dir, () => state, { send: (...a) => send(...a), waitMs: 20 });
  const now = async (change: Partial<AppState>) => {
    state = { ...state, ...change };
    alerts.look(state);
    await new Promise((r) => setTimeout(r, 50));
    return sent.splice(0).map((s) => s.title);
  };
  const asking = thread("a", { state: "asks", waits: "Run ls", ask: { id: "1", kind: "command" } });
  expect(await now({ threads: [thread("a", {})] })).toEqual([]);
  expect(await now({ threads: [asking] })).toEqual(["Run ls?"]);
  expect(await now({})).toEqual([]);
  // Work that was there before the runtime answered is not news.
  expect(await now({ ofr: "up", workstreams: [done("old")] })).toEqual([]);
  expect(await now({ workstreams: [done("old"), done("star")] })).toEqual(["star is ready"]);
  // A thread's turn is off until it is wanted.
  expect(await now({ threads: [thread("a", { state: "done" })] })).toEqual([]);

  const other = { ...asking, id: "b" };
  state = { ...state, threads: [other] };
  alerts.look(state);
  expect(await now({ threads: [thread("b", {})] })).toEqual([]);
  store.update((d) => void (d.seen.read = "2026-01-02T00:00:00Z"));
  expect(await now({ workstreams: [done("read")] })).toEqual([]);

  // A browser that forgot its permission is not told again.
  send = () => Promise.reject(Object.assign(new Error("gone"), { statusCode: 410 }));
  await now({ workstreams: [done("new")] });
  expect(store.data.devices[0]?.push).toBeUndefined();
  alerts.close();
  // The key stays the same, or every phone would have to be asked again.
  expect(new Push(store, dir, () => state).key).toBe(alerts.key);
});
