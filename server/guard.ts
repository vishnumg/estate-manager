import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Way } from "../shared/types.ts";
import type { Remote } from "./remote.ts";

const LOCAL = new Set(["localhost", "127.0.0.1"]);
const COOKIE = "estate-manager";
const YEAR = 60 * 60 * 24 * 365;

/** The key that lets a browser in. It is made once and only its owner can read it. */
export function loadKey(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "key");
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("base64url"), { mode: 0o600 });
  return readFileSync(file, "utf8").trim();
}

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The signed-in device that a request is from, or null for a browser on this computer. */
export type Guarded = { Variables: { device: string | null } };

/**
 * Lets in this computer's own pages and the devices that were signed in. The app can run
 * commands, so another website, another name that points here, or another user of the
 * computer must not reach it.
 */
export function guard(key: string, remote?: Pick<Remote, "way" | "device" | "signIn">): MiddlewareHandler<Guarded> {
  return async (c, next) => {
    const url = new URL(c.req.url);
    const host = (c.req.header("host") ?? "").toLowerCase();
    const isLocal = LOCAL.has(host.replace(/:\d+$/, ""));
    const way = isLocal ? null : ((await remote?.way(host, (name) => c.req.header(name))) ?? null);
    if (!isLocal && !way) return c.text("This address is not allowed.", 403);

    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      if (c.req.header("origin") !== `${isLocal ? "http" : "https"}://${host}`) return c.text("This page is not allowed.", 403);
    }
    if (way && remote) {
      if (url.pathname === "/sign-in") return signIn(c, way, remote);
      const device = remote.device(getCookie(c, `__Host-${COOKIE}`) ?? "", way);
      if (!device) return page(c, 401, "This device is not signed in", "<p>On your computer, open Estate Manager, go to Settings, Phone and alerts, and choose Add a device.</p>");
      c.set("device", device);
      return next();
    }

    const given = url.searchParams.get("key");
    if (given !== null && c.req.method === "GET") {
      if (!same(given, key)) return c.text("This link is no longer valid.", 401);
      // Cookies are shared by every port of a host, so the name carries the port.
      setCookie(c, cookieName(host), key, { httpOnly: true, sameSite: "Strict", path: "/", maxAge: YEAR });
      url.searchParams.delete("key");
      return c.redirect(url.pathname + url.search);
    }
    if (!same(getCookie(c, cookieName(host)) ?? "", key)) {
      return c.text("Open the app with the command estate-manager, which signs this browser in.", 401);
    }
    c.set("device", null);
    return next();
  };
}

/** The code works once, so only a press of the button uses it. A preview of the link does not. */
async function signIn(c: Context, way: Way, remote: Pick<Remote, "signIn">): Promise<Response> {
  if (c.req.method === "GET") {
    const code = (c.req.query("code") ?? "").replace(/[^\w-]/g, "");
    return page(c, 200, "Estate Manager", `<p>Sign this device in? It can then do everything the app can do on your computer.</p><form method="post" action="/sign-in"><input type="hidden" name="code" value="${code}"><button>Sign in</button></form>`);
  }
  if (c.req.method !== "POST") return c.text("Not understood.", 405);
  const secret = remote.signIn(String((await c.req.parseBody()).code ?? ""), way, c.req.header("user-agent") ?? "");
  if (!secret) return page(c, 401, "This code does not work any more", "<p>A code works once, for ten minutes. Make a new one on your computer.</p>");
  // Lax, because Cloudflare's own sign-in page leads back here from another site.
  setCookie(c, COOKIE, secret, { prefix: "host", httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: YEAR });
  return c.redirect("/", 303);
}

const page = (c: Context, status: 200 | 401, title: string, body: string) =>
  c.html(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#f4f4f5;font:16px/1.5 system-ui,sans-serif}main{max-width:360px;padding:24px}h1{font-size:22px}p{color:#a3a3a3}button{width:100%;min-height:48px;border:0;border-radius:10px;background:#6d35d6;color:#fff;font:inherit;font-weight:600}</style><main><h1>${title}</h1>${body}</main></html>`,
    status,
    { "cache-control": "no-store", "referrer-policy": "same-origin", "x-frame-options": "DENY" },
  );

const cookieName = (host: string) => `${COOKIE}-${host.split(":")[1] ?? "80"}`;
