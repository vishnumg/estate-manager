import { userInfo } from "node:os";
import type { Arrival, Automation, Factory, FactoryFile, FactoryFileText, FactoryPage, FactorySpending, FactoryStage, Missed, StartsView } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import type { Config, FactoryView, NetworkPolicy, Ofr, Stage, Task } from "./ofr.ts";
import { tooOld } from "./ofr.ts";
import type { Need } from "./secrets.ts";
import { capital, stageOrder, words } from "./work-view.ts";

const at = (name: string) => `/factories/${encodeURIComponent(name)}`;

export async function readFactory(ofr: Ofr, name: string): Promise<FactoryPage> {
  const [view, config, needs, spending] = await Promise.all([
    ofr.get<FactoryView>(at(name)),
    ofr.get<Config>(`${at(name)}/config`),
    ofr.get<Need[]>(`${at(name)}/secrets`),
    // An older ofrd has no limits.
    ofr.get<Omit<FactorySpending, "factory"> & { autoUpdate?: boolean }>(`${at(name)}/settings`).catch(() => undefined),
  ]);
  return {
    ...describe(view, config, needs),
    ...(spending && { spending: { factory: name, monthSpentUsd: spending.monthSpentUsd, monthLimitUsd: spending.monthLimitUsd, taskLimitUsd: spending.taskLimitUsd } }),
    updates: spending?.autoUpdate ?? true,
  };
}

export function toFactory(view: FactoryView): Factory {
  const g = view.github;
  return {
    name: view.name,
    path: view.path,
    description: view.description ?? "",
    workers: view.workers.length,
    ...(g && {
      github: {
        repo: g.repo,
        folder: g.folder ?? "",
        branch: g.branch,
        ...(g.newCommit && { newCommit: g.newCommit }),
        ...(g.problem && { problem: { text: withoutCommand([g.problem.message, ...(g.problem.diagnostics ?? [])].join("\n")), unread: !g.problem.commit } }),
      },
    }),
  };
}

/** Takes the newest version from GitHub now. */
export const update = (ofr: Ofr, factory: string): Promise<FactoryView> => ofr.post<FactoryView>(`${at(factory)}/update`);
export const setUpdates = (ofr: Ofr, factory: string, on: boolean): Promise<unknown> => ofr.patch(`${at(factory)}/settings`, { autoUpdate: on });

export function describe(view: FactoryView, config: Config, needs: Need[]): Omit<FactoryPage, "updates"> {
  const { manifest, resolved } = config;
  const stages = toFactoryStages(config);
  const harness = (h: string) => ({ "claude-code": "Claude Code", codex: "Codex", gemini: "Gemini" })[h] ?? h;
  return {
    factory: toFactory(view),
    ...(view.commit && { commit: view.commit }),
    stages,
    workers: Object.entries(resolved.workers ?? {})
      .sort(([, a], [, b]) => Number(b.workerRole === "foreman") - Number(a.workerRole === "foreman"))
      .map(([name, w]) => ({
        name,
        harness: harness(w.harness.type),
        model: w.harness.model ?? "",
        skills: w.skills?.map((s) => s.name) ?? [],
        runsIn: w.runner?.name ?? "the default container",
        stages: stages.filter((s) => s.worker === name).map((s) => s.name),
      })),
    scorers: Object.entries(resolved.scorers ?? {}).map(([name, s]) => ({ name, model: s.harness.model ?? "" })),
    repos: manifest.repositories?.map((r) => `${r.owner}/${r.name}`) ?? [],
    secrets: toNeeds(needs),
    network: toNetwork(manifest.networkPolicy),
  };
}

export function toFactoryStages(config: Config): FactoryStage[] {
  const all = config.manifest.blueprint?.stages ?? {};
  const usual = stageOrder(config);
  const inline = (id: string) => config.resolved.stages?.[id]?.stage?.execution === "inline";
  const apart = Object.keys(all).filter((id) => !usual.includes(id) && !inline(id));
  const name = (id: string) => words(all[id]?.displayName ?? id);
  const edges = (to: Stage["to"]) => (!to ? [] : Array.isArray(to) ? to : [typeof to === "string" ? { stage: to } : to]);
  return [...usual, ...apart].map((id) => {
    const stage = all[id] ?? {};
    return {
      id,
      name: name(id),
      worker: stage.worker ?? "",
      asks: Object.values(stage.gates ?? {}).map((g) => g.prompt ?? ""),
      next: edges(stage.to).map((e) => ({ to: e.stage === "end" ? "the end" : inline(e.stage) ? "the foreman's reply" : name(e.stage), ...(e.when && { when: e.when.trim() }) })),
      apart: apart.includes(id),
    };
  });
}

/** Any one login is enough, so a missing one counts only when there is none. */
function toNeeds(needs: Need[]): FactoryPage["secrets"] {
  const signedIn = needs.some((n) => n.role === "harnessLogin" && n.set);
  const logins = needs.filter((n) => n.role === "harnessLogin");
  return needs
    .filter((n) => n.role !== "harnessLogin" || n.set || (!signedIn && n === logins[0]))
    .map((n) => ({ name: n.name, state: n.error ? "unreadable" : n.set ? "set" : "missing" }));
}

function toNetwork(policy?: NetworkPolicy | null): FactoryPage["network"] {
  if (!policy) return { reach: "any", hosts: [] };
  const { allowedHosts, deniedHosts } = policy;
  if (!allowedHosts && deniedHosts?.length) return { reach: "except", hosts: deniedHosts };
  return { reach: "listed", hosts: (allowedHosts ?? []).filter((h) => !deniedHosts?.includes(h)) };
}

type AutomationView = {
  name: string;
  displayName?: string;
  enabled: boolean;
  paused?: boolean;
  target: { stage?: string; worker?: string };
  triggers: { provider: string; event: string; cron?: string; nextFire?: string; url?: string }[];
};
type Delivery = {
  id: string;
  source: string;
  receivedAt: string;
  outcome: "accepted" | "duplicate" | "rejected";
  provider?: string;
  event?: string;
  note?: string;
  started?: { automation: string; task: string }[];
};

export async function readStarts(ofr: Ofr, factory: string): Promise<StartsView> {
  const [automations, deliveries] = await Promise.all([
    ofr.get<AutomationView[]>(`${at(factory)}/automations`),
    ofr.get<Delivery[]>(`${at(factory)}/deliveries?limit=20`),
  ]);
  return { automations: automations.map(toAutomation), arrivals: deliveries.map(toArrival) };
}

const toAutomation = (a: AutomationView): Automation => {
  const target = a.target.stage ?? a.target.worker;
  return {
    name: a.name,
    title: a.displayName ?? words(a.name),
    on: a.enabled,
    paused: a.paused ?? false,
    ...(target && { target: words(target) }),
    triggers: a.triggers.map((t) => ({
      provider: t.provider,
      event: words(t.event),
      ...(t.cron && { cron: t.cron }),
      ...(t.nextFire && { next: t.nextFire }),
      ...(t.url && { url: t.url }),
    })),
  };
};

export const toArrival = (d: Delivery): Arrival => ({
  id: d.id,
  at: d.receivedAt,
  from: d.source.startsWith("webhooks/") ? `Webhook ${d.source.slice(9)}` : d.source === "slack" ? "Slack" : d.source === "linear" ? "Linear" : d.source === "forges/github" ? "GitHub" : d.source,
  event: words(d.event ?? "event"),
  result: d.started?.length ? "Started work" : (d.note ?? { accepted: "Nothing listens for this", duplicate: "Came twice, ignored", rejected: "Refused" }[d.outcome]),
  started: d.started?.map((s) => s.task) ?? [],
});

/** Starts an automation's work now, as its trigger would. */
export const fire = (ofr: Ofr, factory: string, automation: string): Promise<Task> =>
  ofr.post<Task>(`${at(factory)}/automations/${encodeURIComponent(automation)}/fire`, { by: userInfo().username });

/** The first line about a factory with errors names a command to run in a terminal. What is wrong comes after it. */
const withoutCommand = (text: string, instead = "") => text.replace(/^the factory at .*\n/, instead);

export const setPaused = (ofr: Ofr, factory: string, automation: string, paused: boolean): Promise<unknown> =>
  ofr.put(`${at(factory)}/automations/${encodeURIComponent(automation)}/paused`, { paused }).catch(tooOld);

type MissedView = { id: string; factory: string; automation: string; dueAt: string; count: number };
/** An older ofrd forgets what it missed. */
export const readMissed = async (ofr: Ofr): Promise<Missed[]> =>
  (await ofr.get<MissedView[]>("/missed").catch((e) => (e instanceof Problem && e.status === 404 ? [] : Promise.reject(e)))).map((m) => ({
    id: m.id,
    factory: m.factory,
    automation: m.automation,
    title: capital(words(m.automation)),
    dueAt: m.dueAt,
    count: m.count,
  }));
export const answerMissed = (ofr: Ofr, id: string, action: "run" | "skip"): Promise<unknown> =>
  ofr.post(`/missed/${encodeURIComponent(id)}`, { action, by: userInfo().username });

type FileView = { path: string; size: number; sha256: string };

export const listFiles = async (ofr: Ofr, factory: string): Promise<FactoryFile[]> =>
  (await ofr.get<FileView[]>(`${at(factory)}/files`)).map(({ path, size }) => ({ path, size }));

export async function readFile(ofr: Ofr, factory: string, path: string): Promise<FactoryFileText> {
  const file = await ofr.get<{ path: string; content: string; sha256: string }>(`${at(factory)}/files/${path.split("/").map(encodeURIComponent).join("/")}`);
  return { path: file.path, text: file.content, base: file.sha256 };
}

/** All of them or none: ofrd first checks the factory as it would be. */
export async function saveFiles(ofr: Ofr, factory: string, files: FactoryFileText[]): Promise<void> {
  const writes = files.map((f) => ({ path: f.path, content: f.text, base: f.base }));
  await ofr.post(`${at(factory)}/changes`, { writes, by: userInfo().username }).catch((e) => {
    throw e instanceof Problem ? new Problem(withoutCommand(e.message, "Not saved, because the factory would not work:\n"), e.status) : e;
  });
}
