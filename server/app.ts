import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { type Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { AppEvent, AppState, DraftChange, Project } from "../shared/types.ts";
import { Connections } from "./connections.ts";
import { Drafts } from "./drafts.ts";
import { Problem } from "./errors.ts";
import { answerMissed, fire, listFiles, readFactory, readFile, readStarts, saveFiles, setPaused, setUpdates, update } from "./factories.ts";
import { isFolder, listFolders, makeProject, readRepo } from "./git.ts";
import { guard, type Guarded } from "./guard.ts";
import { Hub } from "./hub.ts";
import { Ofr } from "./ofr.ts";
import { Push } from "./push.ts";
import { Remote, WayProblem } from "./remote.ts";
import { Rounds } from "./rounds.ts";
import { Runtime } from "./runtime.ts";
import { FoundKeys, type Places } from "./found-keys.ts";
import { readSecrets, removeSecret, setSecret } from "./secrets.ts";
import { checkSetup } from "./setup.ts";
import type { Store } from "./store.ts";
import { type ThreadOptions, Threads } from "./threads.ts";
import { TaskLists } from "./task-lists.ts";
import { type WorkOptions, Workstreams } from "./workstreams.ts";

export type AppOptions = {
  key: string;
  store: Store;
  /** Where new projects are made. */
  projects: string;
  /** Where factories are kept while they are made. */
  drafts: string;
  /** The app's own folder, and the port it listens on. */
  data: string;
  port: number;
  ofr?: Ofr;
  threads?: ThreadOptions;
  work?: WorkOptions;
  keys?: Places;
};

const words = z.string().max(200_000);
const short = z.string().max(500);
const secretName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, "a secret's name has letters, numbers and underscores");
const mode = z.enum(["default", "acceptEdits", "plan"]);
const secretFor = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("everything") }),
  z.object({ kind: z.literal("factory"), factory: short.min(1) }),
  z.object({ kind: z.literal("project"), repo: short.min(1) }),
]);
const name = z.string().min(1).max(100);
const cron = z.string().max(100).regex(/^\s*(\S+\s+){4}\S+\s*$/, "a schedule has five fields");
const change = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("stage"),
    stage: name,
    worker: name.optional(),
    instructions: words.optional(),
    outputs: words.optional(),
    ask: words.nullable().optional(),
    next: z.array(z.object({ to: name, when: words })).max(20).optional(),
  }),
  z.object({ kind: z.literal("add-stage"), name, worker: name, instructions: words.min(1, "a stage needs instructions"), before: name }),
  z.object({ kind: z.literal("remove-stage"), stage: name }),
  z.object({
    kind: z.literal("worker"),
    worker: name,
    about: words.optional(),
    instructions: words.optional(),
    model: name.or(z.literal("")).optional(),
    effort: name.or(z.literal("")).optional(),
    secrets: z.array(secretName).max(50).nullable().optional(),
  }),
  z.object({ kind: z.literal("add-worker"), name, about: words, instructions: words.min(1, "a worker needs instructions") }),
  z.object({ kind: z.literal("remove-worker"), worker: name }),
  z.object({ kind: z.literal("start"), start: name, on: z.boolean().optional(), cron: cron.optional(), request: words.optional() }),
  z.object({ kind: z.literal("add-start"), name, cron, request: words.min(1, "a start needs a request") }),
  z.object({ kind: z.literal("remove-start"), start: name }),
]) satisfies z.ZodType<DraftChange>;
const usd = z.number().positive("a limit is more than $0").max(1e6).nullable();
const many = z.int().min(0).max(99_999);
const web = z.url({ protocol: /^https?$/, error: "an address starts with https:// or http://" }).max(2_000);
const test = z.object({
  title: short.trim().min(1, "a test task needs a name"),
  request: words.trim().min(1, "a test task needs a request"),
  good: words.trim().min(1, "say what a good result is"),
  answer: words,
  hidden: z.boolean(),
  repos: z.array(z.string().regex(/^github\.com:[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)).max(20),
});
const was = z.object({ id: short, hidden: z.boolean() });
/** The number of a task on a list. */
const entry = z.number().int().positive().max(4_294_967_295);
const bodies = {
  foundKey: z.object({ for: secretFor, name: secretName, from: z.enum(["shell", "superqode", "gh"]), place: z.string().max(4096).optional() }),
  secret: z.object({ for: secretFor, value: z.string().min(1).max(65_536) }),
  noSecret: z.object({ for: secretFor }),
  project: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("github"), repo: short }),
    z.object({ kind: z.literal("new"), name: short, isPublic: z.boolean(), about: words }),
    z.object({ kind: z.literal("folder"), folder: z.string().min(1).max(4096) }),
  ]),
  thread: z.object({ project: short, text: words, mode, model: short }),
  change: z.object({ title: short.optional(), mode: mode.optional(), model: short.optional() }),
  message: z.object({ text: words }),
  threadAnswer: z.object({
    allow: z.boolean(),
    always: z.boolean().optional(),
    answers: z.record(z.string(), words).optional(),
    message: words.optional(),
  }),
  work: z.object({ factory: short, project: short, prompt: words, key: z.string().min(8).max(100) }),
  workAnswer: z.object({ choice: short.optional(), text: words.optional(), limitUsd: z.number().positive().max(1e6).optional() }),
  limits: z.object({ taskLimitUsd: usd, monthLimitUsd: usd }),
  listed: z.object({ title: short, text: words, factory: short, waitsFor: z.array(entry).max(100) }),
  listedChange: z.object({
    title: short.optional(),
    text: words.optional(),
    status: z.enum(["todo", "done", "dropped"]).optional(),
    waitsFor: z.array(entry).max(100).optional(),
    before: entry.nullable().optional(),
  }),
  planLimit: z.object({ limitUsd: usd }),
  again: z.object({ key: z.string().min(8).max(100) }),
  seen: z.object({ id: short.optional() }),
  files: z.object({ files: z.array(z.object({ path: z.string().min(1).max(4096), text: z.string().max(2_000_000), base: short })).min(1).max(200) }),
  factory: z.union([z.object({ path: z.string().min(1).max(4096) }), z.object({ github: z.string().min(1).max(1000) })]),
  paused: z.object({ paused: z.boolean() }),
  missed: z.object({ action: z.enum(["run", "skip"]) }),
  updates: z.object({ on: z.boolean() }),
  cloudflare: z.object({ address: short, emails: z.array(short).max(50) }),
  way: z.object({ way: z.enum(["tailscale", "cloudflare"]) }),
  alerts: z.object({ asks: z.boolean(), delivered: z.boolean(), problem: z.boolean(), turn: z.boolean() }).partial(),
  push: z.object({
    push: z
      .object({ endpoint: z.url({ protocol: /^https$/ }).max(2_000), keys: z.object({ p256dh: short, auth: short }) })
      .nullable(),
  }),
  draft: z.object({
    name: short,
    about: words,
    copy: short.optional(),
    home: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("github"), repo: short, folder: short }),
      z.object({ kind: z.literal("folder"), folder: z.string().min(1).max(4096) }),
    ]),
  }),
  draftChange: change,
  try: z.object({ request: words, project: short.nullable(), secrets: z.array(short).max(100), limitUsd: z.number().positive().max(1e6) }),
  test,
  changedTest: z.object({ was, task: test }),
  noTest: z.object({ was }),
  roundLimit: z.object({ usd }),
  folder: z.object({ folder: z.string().min(1).max(4096) }),
  adopt: z.object({ head: z.string().regex(/^[0-9a-f]{40}$/) }),
  drop: z.object({ why: words }),
  address: z.object({ address: short }),
  infisical: z.object({ url: web.or(z.literal("")), projectId: short, environment: short, path: z.string().max(400), clientId: z.string().max(4096).optional(), clientSecret: z.string().max(4096).optional() }),
  langfuse: z.object({ url: web, projectId: short, secretKey: z.string().max(4096).optional() }),
  defaults: z.object({ sleepMinutes: many.min(1), endDays: many.min(1), vcpus: many.min(1), memoryGb: many.min(1), freeDiskGb: many, runsAtOnce: many, silenceHours: many }),
};

/** The app's server: every route, behind the guard. */
export function createApp({ key, store, projects, drafts: draftsAt, data, port, ofr = new Ofr(), threads: threadOptions, work: workOptions, keys }: AppOptions) {
  const hub = new Hub();
  let telling: NodeJS.Timeout | undefined;
  const changed = () => {
    telling ??= setTimeout(() => {
      telling = undefined;
      const now = state();
      hub.send({ type: "state", state: now });
      push.look(now);
    }, 40);
  };
  const drafts = new Drafts(store, ofr, draftsAt, changed);
  const threads = new Threads(store, hub, changed, { draft: (id) => drafts.place(id), ...threadOptions });
  const work = new Workstreams(ofr, store, hub, changed, workOptions);

  const lists = new TaskLists(ofr, (project) => work.repoOf(project));
  const rounds = new Rounds(ofr, join(data, "tests"));
  const found = new FoundKeys(keys);
  const runtime = new Runtime(ofr);
  const connections = new Connections(ofr, runtime);
  const remote = new Remote(store, port, changed);
  const push = new Push(store, data, () => state());

  const state = (): AppState => ({
    projects: store.data.projects.map((p) => (isFolder(p.folder) ? p : { ...p, missing: true })),
    threads: store.data.threads,
    workstreams: work.list,
    tries: work.tries,
    factories: work.factories,
    drafts: drafts.list,
    missed: work.missed,
    lists: work.lists,
    seen: store.data.seen,
    alerts: store.data.alerts,
    ofr: work.up ? "up" : "down",
  });

  const app = new Hono<Guarded>();
  app.use(guard(key, remote));
  app.use(async (c, next) => {
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("x-frame-options", "DENY");
    c.header("referrer-policy", "no-referrer");
  });
  app.onError((error, c) => {
    if (error instanceof WayProblem) return c.json(error.trouble, error.status);
    if (error instanceof Problem) return c.json({ error: error.message }, error.status);
    if (error instanceof z.ZodError) return c.json({ error: `Not understood: ${error.issues[0]?.message}` }, 400);
    console.error(error);
    return c.json({ error: "Something went wrong. The app's log says more." }, 500);
  });

  const api = new Hono<Guarded>();
  const read = async <T extends z.ZodType>(c: Context, shape: T): Promise<z.infer<T>> =>
    shape.parse(await c.req.json().catch(() => ({})));

  api.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      const queue: AppEvent[] = [{ type: "state", state: state() }];
      let wake = () => {};
      const stop = hub.listen((event) => {
        queue.push(event);
        wake();
      });
      stream.onAbort(() => {
        stop();
        wake();
      });
      const device = c.get("device");
      while (!stream.aborted) {
        // Signed out meanwhile.
        if (device !== null && !remote.isSignedIn(device)) break;
        const event = queue.shift();
        if (event) await stream.writeSSE({ data: JSON.stringify(event) });
        else {
          // A line now and then, so that a dead connection is noticed.
          const quiet = await Promise.race([new Promise<false>((r) => (wake = () => r(false))), stream.sleep(25_000).then(() => true)]);
          if (quiet) await stream.write(": still here\n\n");
        }
      }
      stop();
    }),
  );
  api.get("/setup", async (c) => {
    await work.refresh();
    return c.json(await checkSetup(work.up));
  });
  api.get("/folders", async (c) => c.json(await listFolders(c.req.query("path") ?? homedir())));
  api.get("/models", async (c) => c.json(await threads.models()));

  /** Without an id, everything in the Inbox was looked at. */
  api.post("/seen", async (c) => {
    const { id = "all" } = await read(c, bodies.seen);
    const now = Date.now();
    store.update((d) => {
      d.seen = Object.fromEntries(Object.entries(d.seen).filter(([k, at]) => k === "all" || now - Date.parse(at) < 14 * 24 * 3600_000));
      d.seen[id] = new Date(now).toISOString();
    });
    changed();
    return c.body(null, 204);
  });

  api.post("/projects", async (c) => {
    const made = await makeProject(await read(c, bodies.project), projects);
    const known = store.data.projects.find((p) => p.folder === made.folder);
    if (known) return c.json(known);
    const project: Project = { id: randomUUID(), ...made, repo: (await readRepo(made.folder)).repo };
    store.update((d) => d.projects.push(project));
    await work.refresh();
    changed();
    return c.json(project, 201);
  });
  api.get("/projects/:id/repo", async (c) => {
    const project = store.data.projects.find((p) => p.id === c.req.param("id"));
    if (!project) throw new Problem("This project does not exist.", 404);
    if (!isFolder(project.folder)) return c.json({ repo: project.repo, branch: null, changed: 0 });
    const repo = await readRepo(project.folder);
    if (repo.repo !== project.repo) {
      // Its remote was added or moved since.
      store.update((d) => {
        const p = d.projects.find((x) => x.id === project.id);
        if (p) p.repo = repo.repo;
      });
      changed();
    }
    return c.json(repo);
  });
  /** Takes it off the list. Its folder, repository and conversations stay. */
  api.delete("/projects/:id", async (c) => {
    const id = c.req.param("id");
    await Promise.all(store.data.threads.filter((t) => t.project === id).map((t) => threads.remove(t.id)));
    store.update((d) => void (d.projects = d.projects.filter((p) => p.id !== id)));
    changed();
    return c.body(null, 204);
  });

  api.post("/threads", async (c) => {
    const b = await read(c, bodies.thread);
    return c.json(await threads.start(b.project, b.text, b.mode, b.model), 201);
  });
  api.get("/threads/:id", async (c) => c.json(await threads.detail(c.req.param("id"))));
  api.patch("/threads/:id", async (c) => c.json(await threads.change(c.req.param("id"), await read(c, bodies.change))));
  api.delete("/threads/:id", async (c) => {
    await threads.remove(c.req.param("id"));
    return c.body(null, 204);
  });
  api.post("/threads/:id/messages", async (c) => {
    await threads.send(c.req.param("id"), (await read(c, bodies.message)).text);
    return c.body(null, 204);
  });
  api.post("/threads/:id/asks/:ask", async (c) => {
    await threads.answer(c.req.param("id"), c.req.param("ask"), await read(c, bodies.threadAnswer));
    return c.body(null, 204);
  });
  api.post("/threads/:id/stop", async (c) => {
    await threads.stop(c.req.param("id"));
    return c.body(null, 204);
  });

  api.post("/factories", async (c) => {
    return c.json(await work.addFactory(await read(c, bodies.factory)), 201);
  });
  api.post("/factories/:name/update", async (c) => {
    // Also after a failure: it is shown with the factory.
    await update(ofr, c.req.param("name")).finally(() => {
      work.forget();
      return work.refresh();
    });
    return c.body(null, 204);
  });
  api.put("/factories/:name/updates", async (c) => {
    await setUpdates(ofr, c.req.param("name"), (await read(c, bodies.updates)).on);
    return c.body(null, 204);
  });
  api.delete("/factories/:name", async (c) => {
    await work.removeFactory(c.req.param("name"));
    return c.body(null, 204);
  });
  api.get("/factories/:name/check", async (c) => c.json(await work.check(c.req.param("name"), c.req.query("project") ?? "")));

  api.get("/factories/:name", async (c) => c.json(await readFactory(ofr, c.req.param("name"))));
  api.get("/factories/:name/starts", async (c) => c.json(await readStarts(ofr, c.req.param("name"))));
  api.post("/factories/:name/starts/:automation", async (c) => {
    const task = await fire(ofr, c.req.param("name"), c.req.param("automation"));
    await work.refresh();
    return c.json({ id: task.id }, 201);
  });
  api.put("/factories/:name/starts/:automation/paused", async (c) => {
    await setPaused(ofr, c.req.param("name"), c.req.param("automation"), (await read(c, bodies.paused)).paused);
    return c.body(null, 204);
  });
  api.post("/missed/:id", async (c) => {
    await answerMissed(ofr, c.req.param("id"), (await read(c, bodies.missed)).action);
    await work.refresh();
    return c.body(null, 204);
  });
  api.get("/factories/:name/files", async (c) => c.json(await listFiles(ofr, c.req.param("name"))));
  api.get("/factories/:name/file", async (c) => c.json(await readFile(ofr, c.req.param("name"), c.req.query("path") ?? "")));
  api.put("/factories/:name/files", async (c) => {
    await saveFiles(ofr, c.req.param("name"), (await read(c, bodies.files)).files);
    work.forget();
    await work.refresh();
    return c.body(null, 204);
  });

  /** With words about what it should do, Claude starts on it at once. */
  api.post("/drafts", async (c) => {
    const b = await read(c, bodies.draft);
    const draft = await drafts.create(b);
    if (b.about.trim())
      await drafts.say(draft.id, b.about, threads).catch(async (e) => {
        await drafts.remove(draft.id, threads);
        throw e;
      });
    return c.json(draft, 201);
  });
  api.get("/drafts/:id", async (c) => c.json(await drafts.page(c.req.param("id"))));
  api.delete("/drafts/:id", async (c) => {
    const id = c.req.param("id");
    // Nobody could find its open tries any more.
    await Promise.all(work.tries.filter((t) => t.draft === id && !t.finishedAt).map((t) => work.stop(t.id)));
    await drafts.remove(id, threads);
    return c.body(null, 204);
  });
  api.post("/drafts/:id/changes", async (c) => {
    drafts.change(c.req.param("id"), await read(c, bodies.draftChange));
    return c.body(null, 204);
  });
  api.post("/drafts/:id/messages", async (c) => {
    await drafts.say(c.req.param("id"), (await read(c, bodies.message)).text, threads);
    return c.body(null, 204);
  });
  /** Does one task with the draft, without adding it. */
  api.post("/drafts/:id/tries", async (c) => {
    const b = await read(c, bodies.try);
    const id = await drafts.try(c.req.param("id"), b, b.project === null ? undefined : work.repoOf(b.project));
    await work.refresh();
    return c.json({ id }, 201);
  });
  api.get("/drafts/:id/files", (c) => c.json(drafts.files(c.req.param("id"))));
  api.get("/drafts/:id/file", (c) => c.json(drafts.file(c.req.param("id"), c.req.query("path") ?? "")));
  api.put("/drafts/:id/files", async (c) => {
    drafts.saveFiles(c.req.param("id"), (await read(c, bodies.files)).files);
    return c.body(null, 204);
  });
  api.post("/drafts/:id/save", async (c) => c.json(await drafts.save(c.req.param("id"), (from) => work.addFactory(from))));

  /** A device that was lost must not be able to let others in. */
  const onlyHere = (c: Context<Guarded>) => {
    if (c.get("device") !== null) throw new Problem("Do this on the computer itself.", 403);
  };
  api.get("/remote", (c) => c.json({ ...remote.view(c.get("device")), pushKey: push.key }));
  api.post("/remote/tailscale", async (c) => {
    onlyHere(c);
    await remote.turnOnTailscale();
    return c.body(null, 204);
  });
  api.post("/remote/cloudflare", async (c) => {
    onlyHere(c);
    const { address, emails } = await read(c, bodies.cloudflare);
    await remote.turnOnCloudflare(address, emails);
    return c.body(null, 204);
  });
  api.delete("/remote/:way", async (c) => {
    onlyHere(c);
    await remote.turnOff(bodies.way.parse(c.req.param()).way);
    return c.body(null, 204);
  });
  api.post("/remote/invites", async (c) => {
    onlyHere(c);
    return c.json(remote.invite((await read(c, bodies.way)).way), 201);
  });
  api.delete("/devices/:id", (c) => {
    const id = c.req.param("id");
    if (c.get("device") !== id) onlyHere(c);
    remote.signOut(id);
    return c.body(null, 204);
  });
  /** The device that asks gets alerts from now on, or none any more. The first one shows that it works. */
  api.put("/push", async (c) => {
    const device = c.get("device");
    if (device === null) throw new Problem("This computer shows alerts itself, while the app is open in a tab.");
    const { push: to } = await read(c, bodies.push);
    remote.setPush(device, to ?? undefined);
    if (to)
      await push.tell({ title: "Alerts are on", body: "Estate Manager tells you here what needs you.", to: "/inbox" }, "hello", device).catch(() => {
        remote.setPush(device, undefined);
        throw new Problem("The alert service of this browser did not take a first alert. Try again.", 502);
      });
    return c.body(null, 204);
  });
  api.put("/alerts", async (c) => {
    const kinds = await read(c, bodies.alerts);
    store.update((d) => void Object.assign(d.alerts, kinds));
    changed();
    return c.body(null, 204);
  });

  api.get("/factories/:name/quality", async (c) => c.json(await rounds.quality(c.req.param("name"))));
  api.put("/factories/:name/round-limit", async (c) => {
    await rounds.setLimit(c.req.param("name"), (await read(c, bodies.roundLimit)).usd);
    return c.body(null, 204);
  });
  api.put("/factories/:name/tests-folder", async (c) => {
    await rounds.useFolder(c.req.param("name"), (await read(c, bodies.folder)).folder);
    return c.body(null, 204);
  });
  api.post("/factories/:name/tests", async (c) => {
    await rounds.saveTest(c.req.param("name"), await read(c, bodies.test));
    return c.body(null, 204);
  });
  api.put("/factories/:name/tests", async (c) => {
    const b = await read(c, bodies.changedTest);
    await rounds.saveTest(c.req.param("name"), b.task, b.was);
    return c.body(null, 204);
  });
  api.delete("/factories/:name/tests", async (c) => {
    await rounds.removeTest(c.req.param("name"), (await read(c, bodies.noTest)).was);
    return c.body(null, 204);
  });
  api.post("/factories/:name/rounds", async (c) => {
    const made = await rounds.start(c.req.param("name"), (await read(c, bodies.again)).key);
    await work.refresh();
    return c.json(made, 201);
  });
  api.get("/rounds/:id", async (c) => c.json(await rounds.round(c.req.param("id"))));
  api.post("/rounds/:id/adopt", async (c) => {
    await rounds.adopt(c.req.param("id"), (await read(c, bodies.adopt)).head);
    await work.refresh();
    return c.body(null, 204);
  });
  api.post("/rounds/:id/drop", async (c) => {
    await rounds.drop(c.req.param("id"), (await read(c, bodies.drop)).why);
    return c.body(null, 204);
  });

  api.get("/runtime", async (c) => c.json(await runtime.view()));
  api.get("/runtime/log", async (c) => c.json({ text: await runtime.log() }));
  api.post("/runtime/restart", async (c) => {
    await runtime.restart();
    return c.body(null, 204);
  });
  api.put("/runtime/defaults", async (c) => {
    await runtime.setDefaults(await read(c, bodies.defaults));
    return c.body(null, 204);
  });

  api.get("/connections", async (c) => c.json(await connections.view()));
  api.put("/connections/address", async (c) => {
    const { tailscale, cloudflare } = remote.view(null);
    const own = [tailscale, cloudflare].flatMap((w) => (w ? [new URL(w.address).host] : []));
    await connections.setAddress((await read(c, bodies.address)).address, own);
    return c.body(null, 204);
  });
  api.put("/connections/infisical", async (c) => {
    await connections.setInfisical(await read(c, bodies.infisical));
    return c.body(null, 204);
  });
  api.put("/connections/langfuse", async (c) => {
    await connections.setLangfuse(await read(c, bodies.langfuse));
    return c.body(null, 204);
  });
  api.delete("/connections/:name", async (c) => {
    const name = c.req.param("name");
    if (name === "address") await connections.setAddress(null, []);
    else if (name === "infisical") await connections.setInfisical(null);
    else if (name === "langfuse") await connections.setLangfuse(null);
    else return c.json({ error: "There is no such connection." }, 404);
    return c.body(null, 204);
  });

  api.get("/spending", async (c) => c.json(await work.spending()));
  api.put("/factories/:name/limits", async (c) => {
    await work.setLimits(c.req.param("name"), await read(c, bodies.limits));
    return c.body(null, 204);
  });

  api.get("/secrets", async (c) => c.json(await readSecrets(ofr, work.factories.map((f) => f.name), store.data.projects)));
  /** Which of these names have a value somewhere on this computer. */
  api.get("/found-keys", async (c) => c.json(await found.find(z.array(secretName).max(100).parse((c.req.query("names") ?? "").split(",").filter(Boolean)))));
  api.post("/found-keys", async (c) => {
    const { for: to, ...key } = await read(c, bodies.foundKey);
    await setSecret(ofr, key.name, to, await found.read(key));
    return c.body(null, 204);
  });
  api.put("/secrets/:name", async (c) => {
    const b = await read(c, bodies.secret);
    await setSecret(ofr, c.req.param("name"), b.for, b.value);
    return c.body(null, 204);
  });
  api.delete("/secrets/:name", async (c) => {
    await removeSecret(ofr, c.req.param("name"), (await read(c, bodies.noSecret)).for);
    return c.body(null, 204);
  });

  api.get("/projects/:id/tasks", async (c) => c.json(await lists.read(c.req.param("id"))));
  api.patch("/projects/:id/tasks", async (c) => {
    await lists.pause(c.req.param("id"), (await read(c, bodies.paused)).paused);
    await work.refresh();
    return c.body(null, 204);
  });
  api.post("/projects/:id/tasks", async (c) => {
    await lists.add(c.req.param("id"), await read(c, bodies.listed));
    await work.refresh();
    return c.body(null, 204);
  });
  api.patch("/projects/:id/tasks/:number", async (c) => {
    await lists.change(c.req.param("id"), Number.parseInt(c.req.param("number"), 10) || 0, await read(c, bodies.listedChange));
    await work.refresh();
    return c.body(null, 204);
  });
  api.patch("/projects/:id/plans/:plan", async (c) => {
    await lists.limit(c.req.param("id"), c.req.param("plan"), (await read(c, bodies.planLimit)).limitUsd);
    await work.refresh();
    return c.body(null, 204);
  });

  api.post("/workstreams", async (c) => {
    const b = await read(c, bodies.work);
    return c.json(await work.start(b.factory, b.project, b.prompt, b.key), 201);
  });
  api.get("/workstreams/:id", async (c) => c.json(await work.detail(c.req.param("id"))));
  api.get("/workstreams/:id/start", async (c) => c.json(await work.startedFrom(c.req.param("id"))));
  api.get("/workstreams/:id/runs/:run", async (c) => c.json(await work.run(c.req.param("id"), c.req.param("run"))));
  /** A delivered file to save, or with `?show` to look at. An agent wrote it, so nothing in it may run here. */
  api.get("/workstreams/:id/files/:file", async (c) => {
    const { name, size, type, body } = await work.file(c.req.param("id"), c.req.param("file"), c.req.raw.signal);
    const shown = c.req.query("show") !== undefined ? type : undefined;
    const quoted = encodeURIComponent(name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`);
    return c.body(Readable.toWeb(body) as ReadableStream, 200, {
      "content-type": shown ?? "application/octet-stream",
      "content-length": String(size),
      "content-disposition": `${shown ? "inline" : "attachment"}; filename*=UTF-8''${quoted}`,
      // A browser's PDF viewer does not start in a sandbox. It keeps the file away from the page by itself.
      ...(shown !== "application/pdf" && { "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" }),
    });
  });
  api.post("/workstreams/:id/messages", async (c) => {
    await work.say(c.req.param("id"), (await read(c, bodies.message)).text);
    return c.body(null, 204);
  });
  api.post("/workstreams/:id/asks/:ask", async (c) => {
    await work.answer(c.req.param("id"), c.req.param("ask"), await read(c, bodies.workAnswer));
    return c.body(null, 204);
  });
  api.post("/workstreams/:id/stop", async (c) => {
    await work.stop(c.req.param("id"));
    return c.body(null, 204);
  });
  api.post("/workstreams/:id/again", async (c) => c.json(await work.startOver(c.req.param("id"), (await read(c, bodies.again)).key), 201));
  api.all("/*", (c) => c.json({ error: "There is no such address." }, 404));
  app.route("/api", api);

  return {
    app,
    begin() {
      // After a move to another port, the address has to lead there.
      const { tailscale } = store.data.remote;
      if (tailscale && tailscale.target !== remote.listens) void remote.turnOnTailscale().catch((e: Error) => console.error(e.message));
      return work.begin();
    },
    async close() {
      clearTimeout(telling);
      push.close();
      work.close();
      await threads.close();
    },
  };
}
