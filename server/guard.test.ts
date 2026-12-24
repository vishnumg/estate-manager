import { Hono } from "hono";
import { expect, test } from "vitest";
import { guard } from "./guard.ts";

const app = new Hono();
app.use(guard("secret-key"));
app.all("*", (c) => c.text("in"));

const call = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  app.request(`http://127.0.0.1:8790${path}`, { method, headers: { host: "127.0.0.1:8790", ...headers } });
const cookie = "estate-manager-8790=secret-key";

test("needs the key", async () => {
  expect((await call("/")).status).toBe(401);
  expect((await call("/?key=wrong")).status).toBe(401);
  expect((await call("/", { cookie: "estate-manager-8790=wrong" })).status).toBe(401);
  expect((await call("/", { cookie })).status).toBe(200);
});

test("the key becomes a cookie that scripts and other sites cannot use", async () => {
  const answer = await call("/projects?key=secret-key&a=1");
  expect(answer.status).toBe(302);
  expect(answer.headers.get("location")).toBe("/projects?a=1");
  const set = answer.headers.get("set-cookie");
  expect(set).toContain("HttpOnly");
  expect(set).toContain("SameSite=Strict");
});

test("refuses another name for this computer, even with the cookie", async () => {
  expect((await call("/", { cookie, host: "evil.example:8790" })).status).toBe(403);
});

test("refuses changes from another page", async () => {
  const post = (origin?: string) => call("/api", { cookie, ...(origin && { origin }) }, "POST");
  expect((await post("http://evil.example")).status).toBe(403);
  expect((await post("http://127.0.0.1:3000")).status).toBe(403);
  expect((await post()).status).toBe(403);
  expect((await post("http://127.0.0.1:8790")).status).toBe(200);
});
