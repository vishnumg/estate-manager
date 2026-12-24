import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";

const LOCAL = new Set(["localhost", "127.0.0.1"]);
const COOKIE = "estate-manager";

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

/**
 * Lets only this computer's own pages in. The app can run commands, so another website,
 * another name that points here, or another user of the computer must not reach it.
 */
export function guard(key: string): MiddlewareHandler {
  return async (c, next) => {
    const url = new URL(c.req.url);
    const host = c.req.header("host") ?? "";
    if (!LOCAL.has(host.replace(/:\d+$/, ""))) return c.text("This address is not allowed.", 403);

    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      if (c.req.header("origin") !== `http://${host}`) return c.text("This page is not allowed.", 403);
    }

    const given = url.searchParams.get("key");
    if (given !== null && c.req.method === "GET") {
      if (!same(given, key)) return c.text("This link is no longer valid.", 401);
      // Cookies are shared by every port of a host, so the name carries the port.
      setCookie(c, cookieName(host), key, {
        httpOnly: true,
        sameSite: "Strict",
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
      });
      url.searchParams.delete("key");
      return c.redirect(url.pathname + url.search);
    }
    if (!same(getCookie(c, cookieName(host)) ?? "", key)) {
      return c.text("Open the app with the command estate-manager, which signs this browser in.", 401);
    }
    await next();
  };
}

const cookieName = (host: string) => `${COOKIE}-${host.split(":")[1] ?? "80"}`;
