import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.ts";
import { loadKey } from "./guard.ts";
import { openStore } from "./store.ts";

const { values } = parseArgs({ options: { port: { type: "string", default: process.env.PORT ?? "8790" } } });
const port = Number(values.port);
const data = process.env.ESTATE_MANAGER_DATA ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "estate-manager");
const projects = process.env.ESTATE_MANAGER_PROJECTS ?? join(homedir(), "projects");

const key = loadKey(data);
const { app, begin, close } = createApp({ key, store: openStore(data), projects, drafts: join(data, "drafts"), data, port });

const web = fileURLToPath(new URL("../dist", import.meta.url));
if (!existsSync(web)) console.warn("The page is not built yet. Run pnpm build.");
app.use(
  "/assets/*",
  serveStatic({ root: web, onFound: (_, c) => c.header("cache-control", "public, max-age=31536000, immutable") }),
);
app.use("/*", serveStatic({ root: web, onFound: (_, c) => c.header("cache-control", "no-cache") }));
// Every other address is a screen of the page.
app.get("/*", serveStatic({ root: web, path: "index.html", onFound: (_, c) => c.header("cache-control", "no-cache") }));

const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(`Estate Manager is ready: http://localhost:${port}/?key=${key}`);
  void begin();
});
server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. Is Estate Manager already running?` : error.message);
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    setTimeout(() => process.exit(0), 3_000).unref();
    server.close();
    void close().finally(() => process.exit(0));
  });
