import { Document, isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import type { DraftChange, DraftPage, DraftStage, DraftWorker } from "../shared/types.ts";
import { listAll, readIn, removeIn, writeIn } from "./draft-files.ts";
import { Problem } from "./errors.ts";
import { capital, words } from "./work-view.ts";
import { readYaml, showYaml } from "./yaml-file.ts";

type Edge = { stage: string; when?: string };
type StageSpec = {
  displayName?: string;
  worker?: string;
  prompt?: string | { file: string };
  outputs?: string;
  gates?: Record<string, { prompt?: string; when?: string }>;
  to?: string | Edge | Edge[];
  start?: unknown;
  stages?: unknown;
};
type Trigger = { provider?: string; event?: string; schedule?: { cron?: string } };

class Unreadable extends Error {}

/** YAML that keeps its comments when it is written again. */
function yaml(text: string, path: string): Document {
  const doc = readYaml(text);
  const wrong = doc.errors[0];
  if (wrong) throw new Unreadable(`${path} cannot be read: ${wrong.message.split("\n")[0]}`);
  // An empty file or front matter becomes one that can be filled.
  if (!isMap(doc.contents)) {
    if (doc.contents !== null && !(isScalar(doc.contents) && doc.contents.value === null)) throw new Unreadable(`${path} is not made of fields.`);
    doc.contents = new Document({}).contents as never;
  }
  return doc;
}

type Page = { doc: Document; body: string };
/** A Markdown file with fields on top. */
function page(text: string, path: string): Page {
  const m = /^---[ \t]*\r?\n(?:([^]*?)\r?\n)?---[ \t]*(?:\r?\n([^]*))?$/.exec(text);
  if (!m) return { doc: yaml("", path), body: text.trim() };
  return { doc: yaml(m[1] ?? "", path), body: (m[2] ?? "").trim() };
}
const showPage = ({ doc, body }: Page) => `---\n${showYaml(doc)}---\n${body.trim()}\n`;

const text = (folder: string, path: string) => readIn(folder, path)?.toString("utf8");
const str = (v: unknown) => (typeof v === "string" ? v : "");
const edges = (to: StageSpec["to"]): Edge[] => (!to ? [] : Array.isArray(to) ? to : [typeof to === "string" ? { stage: to } : to]).filter((e) => typeof e?.stage === "string");

/** The parts of a draft that its forms show. Its files may be wrong, so nothing here is taken for granted. */
export function readDraft(folder: string): Omit<DraftPage, "faults" | "unsaved" | "keys"> {
  const files = listAll(folder);
  let unread: string | undefined;
  const attempt = <T>(read: () => T): T | undefined => {
    try {
      return read();
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      unread ??= e.message;
      return undefined;
    }
  };
  const each = <T>(shape: RegExp, read: (name: string, page: Page, fields: Record<string, unknown>) => T): T[] =>
    files.flatMap((path) => {
      const name = shape.exec(path)?.[1];
      if (!name) return [];
      const found = attempt(() => {
        const p = page(text(folder, path) ?? "", path);
        return read(name, p, (p.doc.toJS() ?? {}) as Record<string, unknown>);
      });
      return found === undefined ? [] : [found];
    });

  const factory = (attempt(() => yaml(text(folder, "factory.yaml") ?? "", "factory.yaml").toJS()) ?? {}) as {
    workerDefaults?: { model?: string; harness?: { model?: string; reasoningLevel?: string }; secrets?: unknown };
    blueprint?: { worker?: string; start?: { to?: StageSpec["to"] }; stages?: Record<string, StageSpec | null> };
  };
  const all = factory.blueprint?.stages && typeof factory.blueprint.stages === "object" ? factory.blueprint.stages : {};
  const reached = new Set<string>();
  const queue = edges(factory.blueprint?.start?.to).map((e) => e.stage);
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (!all[id] || reached.has(id)) continue;
    reached.add(id);
    queue.push(...edges(all[id]?.to).map((e) => e.stage));
  }
  const stages: DraftStage[] = Object.entries(all).map(([id, spec]) => {
    const s = spec ?? {};
    const prompt = typeof s.prompt === "string" ? s.prompt : s.prompt?.file ? at(folder, s.prompt) : "";
    const ask = Object.values(s.gates ?? {})[0]?.prompt;
    return {
      id,
      name: capital(words(s.displayName ?? id)),
      worker: str(s.worker),
      inline: s.worker === factory.blueprint?.worker,
      apart: !reached.has(id),
      nested: !!s.stages,
      instructions: prompt.trim(),
      outputs: str(s.outputs).trim(),
      ...(ask && { ask: ask.trim() }),
      next: edges(s.to).map((e) => ({ to: e.stage, when: str(e.when).trim() })),
    };
  });
  stages.sort((a, b) => Number(a.apart) - Number(b.apart));

  const workers: DraftWorker[] = each(/^workers\/([^/]+)\/worker\.md$/, (name, { body }, f) => {
    const harness = (f.harness ?? {}) as { model?: string; reasoningLevel?: string };
    return {
      name,
      about: str(f.description),
      foreman: f.workerRole === "foreman",
      instructions: body,
      model: str(f.model ?? harness.model),
      effort: str(harness.reasoningLevel),
      secrets: Array.isArray(f.secrets) ? f.secrets.map(String) : null,
      skills: files.flatMap((p) => new RegExp(`^workers/${escaped(name)}/skills/([^/]+)/SKILL\\.md$`).exec(p)?.[1] ?? []),
      stages: stages.filter((s) => s.worker === name).map((s) => s.id),
    };
  }).sort((a, b) => Number(b.foreman) - Number(a.foreman));

  const starts = each(/^automations\/([^/]+)\/automation\.md$/, (name, { body }, f) => {
    const triggers = (Array.isArray(f.triggers) ? f.triggers : []) as Trigger[];
    const cron = triggers.length === 1 ? triggers[0]?.schedule?.cron : undefined;
    return {
      name,
      title: str(f.displayName) || capital(words(name)),
      on: f.enabled !== false,
      ...(typeof f.stage === "string" && { stage: f.stage }),
      request: body,
      ...(cron && { cron }),
      triggers: triggers.map((t) => (t.schedule?.cron ? `Schedule ${t.schedule.cron}, in UTC` : `${capital(t.provider ?? "")}: ${words(t.event ?? "")}`)),
    };
  });

  const scorers = each(/^scorers\/([^/]+)\/scorer\.md$/, (name, _, f) => ({
    name: str(f.name) || name,
    about: str(f.description),
    labels: (Array.isArray(f.labels) ? f.labels : []).map((l) => str(l?.value)).filter(Boolean),
    model: str(f.model),
  }));

  // The worker that gets past tasks and can compare versions is the one that improves the factory.
  const improver = each(/^workers\/([^/]+)\/worker\.md$/, (name, _, f) => (f["x-comparisons"] === "run" ? name : "")).find(Boolean);
  const improve = stages.find((s) => improver && s.worker === improver);
  const start = starts.find((s) => improve && s.stage === improve.id);
  const defaults = factory.workerDefaults ?? {};
  return {
    ...(unread && { unread }),
    stages,
    workers,
    starts,
    scorers,
    improves: improve ? { stage: improve.id, ...(start && { start: start.name }) } : null,
    defaults: {
      model: str(defaults.model ?? defaults.harness?.model),
      effort: str(defaults.harness?.reasoningLevel),
      secrets: Array.isArray(defaults.secrets) ? defaults.secrets.map(String) : [],
    },
  };
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A prompt that is a file. ofr says so when it is not there, or not in the factory. */
function at(folder: string, prompt: { file: string }): string {
  try {
    return text(folder, String(prompt.file)) ?? "";
  } catch {
    return "";
  }
}

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** A name for a stage, a worker or a start, from what a person typed. */
export function slug(name: string): string {
  const made = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63).replace(/-+$/, "");
  if (!NAME.test(made)) throw new Problem("A name needs letters or numbers.");
  return made;
}

/** Makes one change to the files of a draft, and leaves everything else in them as it was. */
export function changeDraft(folder: string, change: DraftChange): void {
  try {
    apply(folder, change);
  } catch (e) {
    throw e instanceof Unreadable ? new Problem(`${e.message}. Correct it under Files first.`, 409) : e;
  }
}

function apply(folder: string, change: DraftChange): void {
  const factory = () => yaml(text(folder, "factory.yaml") ?? "", "factory.yaml");
  const save = (doc: Document) => writeIn(folder, "factory.yaml", showYaml(doc));
  const stagesAt = ["blueprint", "stages"];
  const now = () => readDraft(folder);
  const known = <T>(found: T | undefined, what: string): T => {
    if (!found) throw new Problem(`${capital(what)} is not in this draft any more.`, 404);
    return found;
  };
  const edit = (path: string, change: (p: Page) => void, what: string) => {
    const p = page(known(text(folder, path), what), path);
    change(p);
    writeIn(folder, path, showPage(p));
  };
  const put = (doc: Document, path: string[], value: unknown) => (value === undefined ? doc.deleteIn(path) : doc.setIn(path, doc.createNode(value)));
  const newName = (name: string, there: string[], what: string) => {
    const made = slug(name);
    if (there.includes(made)) throw new Problem(`There is already ${what} called ${made}.`, 409);
    return made;
  };

  switch (change.kind) {
    case "stage": {
      const { stages } = now();
      const old = known(stages.find((s) => s.id === change.stage), change.stage);
      const doc = factory();
      const stage = [...stagesAt, old.id];
      if (change.worker !== undefined) put(doc, [...stage, "worker"], change.worker);
      if (change.outputs !== undefined) put(doc, [...stage, "outputs"], change.outputs.trim() || undefined);
      if (change.instructions !== undefined && change.instructions.trim() !== old.instructions) {
        const file = doc.getIn([...stage, "prompt", "file"]);
        if (typeof file === "string") writeIn(folder, file, `${change.instructions.trim()}\n`);
        else put(doc, [...stage, "prompt"], change.instructions.trim());
      }
      if (change.ask !== undefined) ask(doc, stage, old, change.ask?.trim() || null);
      if (change.next) {
        const next = change.next.map((n) => ({ stage: n.to, when: n.when.trim() }));
        if (!next.length) throw new Problem("Work needs somewhere to go next.");
        if (next.length > 1 && next.some((n) => !n.when)) throw new Problem("With more than one way out, say for each when it is taken.");
        put(doc, [...stage, "to"], next.length === 1 && !next[0]?.when ? next[0]?.stage : next);
      }
      return save(doc);
    }
    case "add-stage": {
      const { stages, workers } = now();
      const id = newName(change.name, [...stages.map((s) => s.id), "start", "end", "foreman"], "a stage");
      known(workers.find((w) => w.name === change.worker), change.worker);
      const at = change.before === "end" ? stages.length : stages.findIndex((s) => s.id === change.before);
      if (at < 0) known(undefined, change.before);
      const doc = factory();
      // What came to that stage from before it now comes here first. Ways back to it stay.
      const from = stages.slice(0, at).filter((s) => !s.apart);
      for (const s of from) turn(doc, [...stagesAt, s.id, "to"], change.before, id);
      if (!from.length || !from.some((s) => s.next.some((n) => n.to === change.before))) turn(doc, ["blueprint", "start", "to"], change.before, id);
      const node = doc.createPair(id, { worker: change.worker, prompt: change.instructions.trim(), to: change.before });
      const map = doc.getIn(stagesAt) as YAMLMap | undefined;
      if (!isMap(map)) throw new Problem("This draft has no stages to add to.", 409);
      const place = map.items.findIndex((p) => String(isScalar(p.key) ? p.key.value : p.key) === change.before);
      map.items.splice(place < 0 ? map.items.length : place, 0, node as never);
      return save(doc);
    }
    case "remove-stage": {
      const { stages, starts } = now();
      const old = known(stages.find((s) => s.id === change.stage), change.stage);
      const start = starts.find((s) => s.stage === old.id);
      if (start) throw new Problem(`${start.title} starts with this stage. Remove that first.`, 409);
      // Work goes on to where this stage would have sent it when all was well.
      const order = stages.map((s) => s.id);
      const after = old.next.map((n) => n.to).filter((to) => to !== old.id);
      const on = after.filter((to) => to === "end" || order.indexOf(to) > order.indexOf(old.id)).at(-1) ?? "end";
      const doc = factory();
      for (const s of stages) if (s.id !== old.id) turn(doc, [...stagesAt, s.id, "to"], old.id, on);
      if (on === "end" && stages.filter((s) => !s.apart).length === 1) throw new Problem("This is the only stage, so it has to stay.", 409);
      turn(doc, ["blueprint", "start", "to"], old.id, on);
      doc.deleteIn([...stagesAt, old.id]);
      return save(doc);
    }
    case "worker": {
      const file = `workers/${change.worker}/worker.md`;
      return edit(
        file,
        (p) => {
          if (change.about !== undefined) put(p.doc, ["description"], change.about.trim() || undefined);
          if (change.instructions !== undefined) p.body = change.instructions;
          if (change.model !== undefined) {
            // `model` is the short form of `harness.model`, and only one of them may be there.
            if (change.model && p.doc.has("model")) put(p.doc, ["model"], change.model);
            else {
              p.doc.delete("model");
              harness(p.doc, "model", change.model);
            }
          }
          if (change.effort !== undefined) {
            const short = p.doc.get("model");
            if (change.effort && typeof short === "string") {
              p.doc.delete("model");
              harness(p.doc, "model", short);
            }
            harness(p.doc, "reasoningLevel", change.effort);
          }
          if (change.secrets !== undefined) {
            put(p.doc, ["secrets"], change.secrets ?? undefined);
            // What a worker gets has to be named by the factory.
            const doc = factory();
            const all = ((doc.toJS() ?? {}) as { secrets?: unknown[] }).secrets ?? [];
            const added = (change.secrets ?? []).filter((s) => !all.includes(s));
            if (added.length) {
              if (isSeq(doc.get("secrets"))) for (const name of added) doc.addIn(["secrets"], name);
              else put(doc, ["secrets"], added);
              save(doc);
            }
          }
        },
        change.worker,
      );
    }
    case "add-worker": {
      const name = newName(change.name, now().workers.map((w) => w.name), "a worker");
      const doc = new Document({ description: change.about.trim() || undefined, workerRole: "custom" });
      return writeIn(folder, `workers/${name}/worker.md`, showPage({ doc, body: change.instructions }));
    }
    case "remove-worker": {
      const old = known(now().workers.find((w) => w.name === change.worker), change.worker);
      if (old.foreman) throw new Problem("Every factory needs its foreman.", 409);
      if (old.stages.length) throw new Problem(`${capital(old.name)} works on ${old.stages.join(", ")}. Give that to another worker first.`, 409);
      return removeIn(folder, `workers/${old.name}`);
    }
    case "start": {
      const old = known(now().starts.find((s) => s.name === change.start), change.start);
      return edit(
        `automations/${old.name}/automation.md`,
        (p) => {
          if (change.on !== undefined) put(p.doc, ["enabled"], change.on);
          if (change.cron !== undefined) {
            if (!old.cron) throw new Problem(`${old.title} has no schedule of its own to change.`, 409);
            p.doc.setIn(["triggers", 0, "schedule", "cron"], change.cron);
          }
          if (change.request !== undefined) p.body = change.request;
        },
        change.start,
      );
    }
    case "add-start": {
      const name = newName(change.name, now().starts.map((s) => s.name), "a start");
      const doc = new Document({
        displayName: change.name.trim(),
        enabled: true,
        triggers: [{ provider: "schedule", event: "cron_fired", schedule: { name, cron: change.cron } }],
      });
      return writeIn(folder, `automations/${name}/automation.md`, showPage({ doc, body: change.request }));
    }
    case "remove-start": {
      known(now().starts.find((s) => s.name === change.start), change.start);
      return removeIn(folder, `automations/${change.start}`);
    }
  }
}

function harness(doc: Document, key: string, value: string): void {
  if (value) return void doc.setIn(["harness", key], value);
  doc.deleteIn(["harness", key]);
  const rest = doc.get("harness");
  if (isMap(rest) && rest.items.length === 0) doc.delete("harness");
}

/** Makes every way to one stage lead to another. */
function turn(doc: Document, path: string[], from: string, to: string): void {
  const now = doc.getIn(path);
  if (now === from) return void doc.setIn(path, to);
  for (const edge of isSeq(now) ? now.items : [now]) if (isMap(edge) && edge.get("stage") === from) edge.set("stage", to);
}

const ANSWERS = "'approved', or 'changes' with what to change";
function ask(doc: Document, stage: string[], old: DraftStage, prompt: string | null): void {
  const gates = doc.getIn([...stage, "gates"]);
  const first = isMap(gates) ? gates.items[0] : undefined;
  const name = first && isScalar(first.key) ? String(first.key.value) : undefined;
  if (prompt === null) {
    if (name === undefined) return;
    doc.deleteIn([...stage, "gates", name]);
    if (isMap(gates) && gates.items.length === 0) doc.deleteIn([...stage, "gates"]);
    return;
  }
  if (name !== undefined) return void doc.setIn([...stage, "gates", name, "prompt"], prompt);
  doc.setIn([...stage, "gates"], doc.createNode({ approval: { prompt, outputs: ANSWERS, "x-answers": ["approved", "changes"] } }));
  // An answer needs a way out of its own. The worker does its work again when changes are asked for.
  if (old.next.length === 1 && !old.next[0]?.when)
    doc.setIn(
      [...stage, "to"],
      doc.createNode([
        { stage: old.next[0]?.to, when: "The person approved." },
        { stage: old.id, when: "The person asked for changes." },
      ]),
    );
}
