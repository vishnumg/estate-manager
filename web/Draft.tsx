import { type ReactNode, useEffect, useRef, useState } from "react";
import { fromCron, toCron, type Weekly, weeklySays } from "../shared/schedule.ts";
import type { AppState, Draft, DraftChange, DraftPage, DraftStage, DraftStart, DraftWorker, Factory } from "../shared/types.ts";
import { call, useEvents } from "./api.ts";
import { Files } from "./Files.tsx";
import { capital, Composer, Dot, Problem, Top, useAction, useRead } from "./parts.tsx";
import { go, Link } from "./router.tsx";
import { Conversation } from "./Threads.tsx";
import { TryForm, TryScreen } from "./Try.tsx";

const TABS = [
  ["", "Stages"],
  ["workers", "Workers"],
  ["starts", "Starts by itself"],
  ["quality", "Quality"],
  ["try", "Try it"],
  ["files", "Files"],
  // On a wide screen the conversation is always beside the rest.
  ["claude", "Claude"],
] as const;

type Parts = { page: DraftPage; base: string; change: (change: DraftChange) => Promise<void> };

/** A factory that is being made: its parts, and the conversation with Claude about it. */
export function DraftScreen({ state, id, tab, item }: { state: AppState; id: string; tab: string; item: string }) {
  const draft = state.drafts.find((d) => d.id === id);
  const thread = state.threads.find((t) => t.id === draft?.thread);
  const base = `/drafts/${id}`;
  // Each finished step of Claude may have changed a file.
  const [steps, setSteps] = useState(0);
  const soon = useRef<number>(undefined);
  useEvents(
    (event) => {
      if (event.type !== "item" || event.thread !== draft?.thread || event.item.kind !== "tool" || event.item.state === "working") return;
      clearTimeout(soon.current);
      soon.current = window.setTimeout(() => setSteps((n) => n + 1), 300);
    },
    [draft?.thread],
  );
  useEffect(() => () => clearTimeout(soon.current), []);
  // On a phone the tabs are wider than the screen.
  useEffect(() => void document.querySelector(".tabs [aria-current]")?.scrollIntoView({ inline: "center", block: "nearest" }), [tab, !draft]);
  const news = `${steps} ${thread?.state} ${state.ofr} ${draft?.saved?.at}`;
  const { found: page, error, read } = useRead<DraftPage>(base, [news]);
  if (!draft)
    return (
      <>
        <Top title="Draft" />
        <div className="middle">
          <p>
            This draft is not here any more. <Link to="/factories">See all factories</Link>
          </p>
        </div>
      </>
    );
  const errors = page?.faults?.filter((f) => f.severity === "error").length ?? 0;
  const change = async (c: DraftChange) => {
    await call(`${base}/changes`, c);
    await read();
  };
  const parts = page && { page, base, change };
  return (
    <>
      <Top title={draft.name} sub={draft.changes ? "Changes to a factory" : "Draft, only in this app"}>
        {page && (
          <span className={`row small ${errors ? "bad" : "soft"}`} style={{ gap: 8 }} role="status">
            <Dot state={!page.faults ? "stopped" : errors ? "failed" : "done"} />
            {!page.faults ? "Not checked" : errors ? `${errors} ${errors === 1 ? "error" : "errors"}` : "No errors"}
          </span>
        )}
        <Link to={`${base}/save`} className="button main">
          Save
        </Link>
      </Top>
      <nav className="tabs" aria-label="Draft">
        {TABS.map(([t, title]) => (
          <Link key={t} to={t ? `${base}/${t}` : base} className={t === "claude" ? "phone-only" : ""} {...(t === (tab === "stages" ? "" : tab) && { "aria-current": "page" as const })}>
            {title}
          </Link>
        ))}
      </nav>
      <div className={`draft${tab === "claude" ? " talks" : ""}`}>
        <div className="parts">
          {tab === "files" ? (
            <Files
              api={base}
              link={`${base}/files`}
              file={item}
              news={news}
              says={{ changed: "They are saved in the draft, also while they have errors.", saved: "Saved in the draft.", idle: "Changes are saved in the draft." }}
              onSaved={() => void read()}
            />
          ) : (
            <div className="scroll">
              <div className="page" style={{ gap: 24 }}>
                <Problem text={error} />
                {page && tab !== "save" && <Faults page={page} base={base} />}
                {parts &&
                  (tab === "workers" ? (
                    <Workers {...parts} chosen={item} />
                  ) : tab === "starts" ? (
                    <Starts {...parts} />
                  ) : tab === "quality" ? (
                    <Quality {...parts} />
                  ) : tab === "try" ? (
                    item ? <TryScreen draft={draft} id={item} isScored={parts.page.scorers.length > 0} key={item} /> : <TryForm state={state} draft={draft} page={parts.page} />
                  ) : tab === "save" ? (
                    <Save {...parts} state={state} draft={draft} />
                  ) : (
                    <Stages {...parts} chosen={item} />
                  ))}
              </div>
            </div>
          )}
        </div>
        <section className="talk beside" aria-label="Tell Claude what to change">
          {thread ? (
            <Conversation thread={thread} folder="the draft" label="Tell Claude what to change" />
          ) : (
            <div className="main">
              <div className="scroll">
                <div className="feed">
                  <p className="soft">Say what this factory should do differently. Claude changes the files, and ofr checks them.</p>
                </div>
              </div>
              <div className="bottom">
                <Composer label="Tell Claude what to change" draft={`draft-${id}`} send={(text) => call(`${base}/messages`, { text })} />
              </div>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

/** What is wrong, in ofr's words, with the way to the place. */
function Faults({ page, base }: { page: DraftPage; base: string }) {
  if (!page.faults) return <p className="soft">The factory runtime is not running, so nobody has checked this draft.</p>;
  if (!page.faults.length && !page.unread) return null;
  const bad = page.faults.some((f) => f.severity === "error");
  return (
    <section className={`card ${bad ? "cut" : ""}`} aria-label="What is wrong">
      <h2>{bad ? "This would not run yet" : "Worth a look"}</h2>
      {page.unread && !bad && <p className="soft">{page.unread}</p>}
      <ul className="col" style={{ gap: 10, margin: 0, paddingLeft: 18 }}>
        {page.faults.slice(0, 8).map((f, i) => (
          <li key={i} style={{ overflowWrap: "anywhere" }}>
            {f.text}
            {f.help && <span className="soft"> {capital(f.help)}</span>}
            {f.file && (
              <div className="small">
                <Link to={`${base}/files/${encodeURIComponent(f.file)}`}>
                  {f.file}
                  {f.line && `, line ${f.line}`}
                </Link>
              </div>
            )}
          </li>
        ))}
      </ul>
      {page.faults.length > 8 && <p className="soft small">And {page.faults.length - 8} more.</p>}
    </section>
  );
}

/** What was typed over what is there. What Claude changes meanwhile shows in the other fields. */
function useEdits<T extends object>(source: T): { now: T; edits: Partial<T>; edit: (change: Partial<T>) => void; clear: () => void } {
  const [edits, setEdits] = useState<Partial<T>>({});
  return { now: { ...source, ...edits }, edits, edit: (change) => setEdits((e) => ({ ...e, ...change })), clear: () => setEdits({}) };
}

/** A form's last row. */
function Finish({ dirty, busy, error, clear, children }: { dirty: boolean; busy: boolean; error: string; clear: () => void; children?: ReactNode }) {
  return (
    <>
      <Problem text={error} />
      <div className="row wrap">
        {children}
        <span className="grow" />
        {dirty && (
          <button type="button" className="button" disabled={busy} onClick={clear}>
            Discard
          </button>
        )}
        <button type="submit" className="button main" disabled={busy || !dirty}>
          Keep changes
        </button>
      </div>
    </>
  );
}

const Area = ({ label, value, set, rows = 4, hint }: { label: string; value: string; set: (text: string) => void; rows?: number; hint?: string }) => (
  <label className="field">
    {label}
    <textarea value={value} rows={rows} onChange={(e) => set(e.target.value)} />
    {hint && <span className="small">{hint}</span>}
  </label>
);

function Stages({ page, base, change, chosen }: Parts & { chosen: string }) {
  const [adding, setAdding] = useState(false);
  const stage = page.stages.find((s) => s.id === chosen);
  const box = (s: DraftStage) => (
    <li key={s.id} className={s.ask ? "asks" : ""}>
      <Link to={s.id === chosen ? base : `${base}/stages/${s.id}`} {...(s.id === chosen && { "aria-current": "true" as const })}>
        <strong>{s.name}</strong>
        <span className="soft small">{s.worker !== s.id && `by ${s.worker || "nobody"}`}</span>
        {s.ask && <span className="small can-ask">asks you</span>}
      </Link>
    </li>
  );
  const apart = page.stages.filter((s) => s.apart);
  return (
    <>
      <div className="row wrap">
        <p className="soft grow">Click a stage to change it.</p>
        {!adding && page.stages.length > 0 && (
          <button type="button" className="button" onClick={() => setAdding(true)}>
            Add a stage
          </button>
        )}
      </div>
      <ol className="stages open" aria-label="Stages">
        {page.stages.filter((s) => !s.apart).map(box)}
      </ol>
      {apart.length > 0 && (
        <>
          <p className="soft small">Apart from ordinary work, when something else starts it:</p>
          <ol className="stages open" aria-label="Stages apart">
            {apart.map(box)}
          </ol>
        </>
      )}
      {adding && <AddStage page={page} change={change} done={(to) => (setAdding(false), to && go(`${base}/stages/${to}`))} />}
      {!adding && stage && <Stage key={stage.id} stage={stage} page={page} base={base} change={change} />}
    </>
  );
}

function Stage({ stage, page, base, change }: Parts & { stage: DraftStage }) {
  const { now, edits, edit, clear } = useEdits(stage);
  const { busy, error, act } = useAction();
  const name = (id: string) => (id === "end" ? "the end" : (page.stages.find((s) => s.id === id)?.name ?? id));
  const way = (i: number, next: Partial<DraftStage["next"][number]>) => edit({ next: now.next.map((n, at) => (at === i ? { ...n, ...next } : n)) });
  if (stage.nested)
    return (
      <section className="card" aria-label={stage.name}>
        <h2>{stage.name}</h2>
        <p>
          This stage has stages of its own, so it is changed in <Link to={`${base}/files/factory.yaml`}>factory.yaml</Link> or by Claude.
        </p>
      </section>
    );
  return (
    <form
      className="card"
      aria-label={stage.name}
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          const { worker, instructions, outputs, next } = edits;
          await change({
            kind: "stage",
            stage: stage.id,
            ...(worker !== undefined && { worker }),
            ...(instructions !== undefined && { instructions }),
            ...(outputs !== undefined && { outputs }),
            ...(next && { next }),
            ...("ask" in edits && { ask: edits.ask ?? null }),
          });
          clear();
        });
      }}
    >
      <h2>{stage.name}</h2>
      <label className="field">
        Done by
        <span className="row">
          <select className="button grow" style={{ maxWidth: "none" }} value={now.worker} onChange={(e) => edit({ worker: e.target.value })}>
            {!page.workers.some((w) => w.name === now.worker) && <option value={now.worker}>{now.worker || "nobody"}</option>}
            {page.workers.map((w) => (
              <option key={w.name}>{w.name}</option>
            ))}
          </select>
          <Link to={`${base}/workers/${encodeURIComponent(stage.worker)}`}>Open worker</Link>
        </span>
      </label>
      <Area label="What it does here" value={now.instructions} set={(instructions) => edit({ instructions })} rows={5} />
      <Area label="What it hands over" value={now.outputs} set={(outputs) => edit({ outputs })} rows={2} hint="The next stages know only this and the request." />
      <fieldset className="col" style={{ gap: 10 }}>
        <legend className="soft small">Where the work goes next</legend>
        {now.next.map((n, i) => (
          <div key={i} className="way">
            <select className="button" aria-label="Goes to" value={n.to} onChange={(e) => way(i, { to: e.target.value })}>
              {[...new Set([...page.stages.map((s) => s.id), "end", n.to])].map((id) => (
                <option key={id} value={id}>
                  {name(id)}
                </option>
              ))}
            </select>
            <input aria-label="When" placeholder={now.next.length > 1 ? "when" : "always"} value={n.when} onChange={(e) => way(i, { when: e.target.value })} />
            {now.next.length > 1 && (
              <button type="button" className="button" onClick={() => edit({ next: now.next.filter((_, at) => at !== i) })}>
                Remove
              </button>
            )}
          </div>
        ))}
        <div>
          <button type="button" className="link" onClick={() => edit({ next: [...now.next, { to: "end", when: "" }] })}>
            Add a way out
          </button>
        </div>
        {now.next.length > 1 && <p className="soft small">The first one that holds is taken.</p>}
      </fieldset>
      <label className="row">
        <input type="checkbox" checked={now.ask !== undefined} onChange={(e) => edit({ ask: e.target.checked ? "Show the work. Is it right?" : undefined })} />
        Ask me before it goes on
      </label>
      {now.ask !== undefined && (
        <Area
          label="What to show me"
          value={now.ask}
          set={(ask) => edit({ ask })}
          rows={2}
          hint={stage.ask === undefined ? "You answer with Approve or Ask for changes. The ways out are set to match when you keep this." : "You answer with a button or in your own words."}
        />
      )}
      <Finish dirty={Object.keys(edits).length > 0} busy={busy} error={error} clear={clear}>
        <button type="button" className="button" disabled={busy} onClick={() => void act(() => change({ kind: "remove-stage", stage: stage.id }))}>
          Remove stage
        </button>
      </Finish>
    </form>
  );
}

function AddStage({ page, change, done }: Omit<Parts, "base"> & { done: (stage?: string) => void }) {
  const usual = page.stages.filter((s) => !s.apart);
  const [name, setName] = useState("");
  const [worker, setWorker] = useState(page.workers.find((w) => !w.foreman)?.name ?? page.workers[0]?.name ?? "");
  const [before, setBefore] = useState(usual.at(-1)?.id ?? "end");
  const [instructions, setInstructions] = useState("");
  const { busy, error, act } = useAction();
  return (
    <form
      className="card"
      aria-label="Add a stage"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await change({ kind: "add-stage", name, worker, before, instructions });
          done(name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""));
        });
      }}
    >
      <h2>Add a stage</h2>
      <div className="two">
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label className="field">
          Done by
          <select className="button" style={{ maxWidth: "none" }} value={worker} onChange={(e) => setWorker(e.target.value)}>
            {page.workers.map((w) => (
              <option key={w.name}>{w.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Comes before
          <select className="button" style={{ maxWidth: "none" }} value={before} onChange={(e) => setBefore(e.target.value)}>
            {usual.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value="end">the end</option>
          </select>
        </label>
      </div>
      <Area label="What it does" value={instructions} set={setInstructions} />
      <Problem text={error} />
      <div className="row">
        <span className="grow" />
        <button type="button" className="button" onClick={() => done()}>
          Cancel
        </button>
        <button type="submit" className="button main" disabled={busy || !name.trim() || !instructions.trim()}>
          Add stage
        </button>
      </div>
    </form>
  );
}

function Workers({ page, base, change, chosen }: Parts & { chosen: string }) {
  const [adding, setAdding] = useState(false);
  const worker = page.workers.find((w) => w.name === chosen) ?? page.workers[0];
  return (
    <>
      <div className="row wrap" style={{ gap: 8 }}>
        {page.workers.map((w) => (
          <Link key={w.name} to={`${base}/workers/${encodeURIComponent(w.name)}`} className="button" {...(!adding && w === worker && { "aria-current": "true" as const })}>
            {w.name}
          </Link>
        ))}
        {!adding && (
          <button type="button" className="link" onClick={() => setAdding(true)}>
            Add a worker
          </button>
        )}
      </div>
      {adding ? <AddWorker change={change} done={() => setAdding(false)} /> : worker && <Worker key={worker.name} worker={worker} page={page} base={base} change={change} />}
    </>
  );
}

const MODELS = [
  ["claude-opus-5-6", "Opus"],
  ["claude-sonnet-5-6", "Sonnet"],
  ["claude-haiku-5-5", "Haiku"],
] as const;
const modelName = (id: string) => MODELS.find(([m]) => m === id)?.[1] ?? id;
const EFFORTS = ["low", "medium", "high"];

function Worker({ worker, page, base, change }: Parts & { worker: DraftWorker }) {
  const { now, edits, edit, clear } = useEdits(worker);
  const { busy, error, act } = useAction();
  const [secrets, setSecrets] = useState<string | null>(null);
  const own = secrets ?? (worker.secrets ?? page.defaults.secrets).join(", ");
  const names = own.split(/[\s,]+/).filter(Boolean);
  const discard = () => {
    clear();
    setSecrets(null);
  };
  const usual = page.defaults;
  return (
    <form
      className="card"
      aria-label={worker.name}
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          const { about, instructions, model, effort } = edits;
          await change({
            kind: "worker",
            worker: worker.name,
            ...(about !== undefined && { about }),
            ...(instructions !== undefined && { instructions }),
            ...(model !== undefined && { model }),
            ...(effort !== undefined && { effort }),
            ...(secrets !== null && { secrets: names.join() === usual.secrets.join() ? null : names }),
          });
          discard();
        });
      }}
    >
      <div>
        <h2>{worker.name}</h2>
        <p className="soft small">
          {worker.foreman ? "Talks to you and leads the work" : worker.stages.length ? `Works on ${worker.stages.join(", ")}` : "Works on no stage yet"}
          {worker.skills.length > 0 && `. Skills: ${worker.skills.join(", ")}`}
        </p>
      </div>
      <label className="field">
        In one line
        <input value={now.about} onChange={(e) => edit({ about: e.target.value })} />
      </label>
      <Area label="Instructions" value={now.instructions} set={(instructions) => edit({ instructions })} rows={14} />
      <div className="two">
        <label className="field">
          Model
          <select className="button" style={{ maxWidth: "none" }} value={now.model} onChange={(e) => edit({ model: e.target.value })}>
            <option value="">{usual.model ? `${modelName(usual.model)}, like the others` : "Like the others"}</option>
            {MODELS.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            {now.model && !MODELS.some(([id]) => id === now.model) && <option value={now.model}>{now.model}</option>}
          </select>
        </label>
        <label className="field">
          Effort
          <select className="button" style={{ maxWidth: "none" }} value={now.effort} onChange={(e) => edit({ effort: e.target.value })}>
            <option value="">{usual.effort ? `${capital(usual.effort)}, like the others` : "The model's own"}</option>
            {[...new Set([...EFFORTS, now.effort].filter(Boolean))].map((e) => (
              <option key={e} value={e}>
                {capital(e)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        Secrets it gets
        <input value={own} onChange={(e) => setSecrets(e.target.value)} placeholder="none" autoCapitalize="none" spellCheck={false} />
        <span className="small">
          Only their names, with commas between. The values are set under <Link to="/settings/secrets">Secrets</Link>.
        </span>
      </label>
      <p className="soft small">
        Skills, websites it can reach and its container are in <Link to={`${base}/files/${encodeURIComponent(`workers/${worker.name}/worker.md`)}`}>its files</Link>. Claude can change them too.
      </p>
      <Finish dirty={Object.keys(edits).length > 0 || secrets !== null} busy={busy} error={error} clear={discard}>
        {!worker.foreman && (
          <button type="button" className="button" disabled={busy} onClick={() => void act(() => change({ kind: "remove-worker", worker: worker.name }))}>
            Remove worker
          </button>
        )}
      </Finish>
    </form>
  );
}

function AddWorker({ change, done }: { change: Parts["change"]; done: () => void }) {
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [instructions, setInstructions] = useState("");
  const { busy, error, act } = useAction();
  return (
    <form
      className="card"
      aria-label="Add a worker"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await change({ kind: "add-worker", name, about, instructions });
          done();
        });
      }}
    >
      <h2>Add a worker</h2>
      <label className="field">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      <label className="field">
        In one line
        <input value={about} onChange={(e) => setAbout(e.target.value)} />
      </label>
      <Area label="Instructions" value={instructions} set={setInstructions} rows={8} />
      <Problem text={error} />
      <div className="row">
        <span className="grow" />
        <button type="button" className="button" onClick={done}>
          Cancel
        </button>
        <button type="submit" className="button main" disabled={busy || !name.trim() || !instructions.trim()}>
          Add worker
        </button>
      </div>
    </form>
  );
}

function Starts({ page, base, change }: Parts) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <p className="soft">Nothing here starts while the factory is a draft. Times are yours.</p>
      {page.starts.map((s) => (
        <Start key={s.name} start={s} base={base} change={change} />
      ))}
      {adding ? (
        <StartForm
          title="Add a schedule"
          first={{ name: "", request: "", when: { days: [5], time: "16:00" } }}
          cancel={() => setAdding(false)}
          keep={async (s) => {
            await change({ kind: "add-start", name: s.name, request: s.request, cron: s.when ? toCron(s.when) : "" });
            setAdding(false);
          }}
        />
      ) : (
        <div className="row wrap">
          <button type="button" className="button" onClick={() => setAdding(true)}>
            Add a schedule
          </button>
          <span className="soft small">For a start from GitHub, Slack, Linear or another program, tell Claude when it should start.</span>
        </div>
      )}
    </>
  );
}

function Start({ start: s, base, change }: { start: DraftStart; base: string; change: Parts["change"] }) {
  const [changing, setChanging] = useState(false);
  const { busy, error, act } = useAction();
  const when = s.cron ? fromCron(s.cron) : null;
  if (changing)
    return (
      <StartForm
        title={s.title}
        first={{ request: s.request, when }}
        cancel={() => setChanging(false)}
        keep={async (next) => {
          await change({ kind: "start", start: s.name, request: next.request, ...(next.when && { cron: toCron(next.when) }) });
          setChanging(false);
        }}
      />
    );
  return (
    <section className="card" aria-label={s.title}>
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 220 }}>
          <h2>{s.title}</h2>
          <p className="soft small">
            {when ? weeklySays(when) : s.triggers.join(", ")}
            {s.stage && `. Goes straight to ${s.stage}`}
          </p>
        </div>
        <label className="row small">
          <input type="checkbox" checked={s.on} disabled={busy} onChange={(e) => void act(() => change({ kind: "start", start: s.name, on: e.target.checked }))} />
          On once it is saved
        </label>
        <button type="button" className="button" onClick={() => setChanging(true)}>
          Change
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => void act(() => change({ kind: "remove-start", start: s.name }))}>
          Remove
        </button>
      </div>
      {s.request && <p style={{ whiteSpace: "pre-wrap" }}>{s.request}</p>}
      {!when && (
        <p className="soft small">
          What starts it is in <Link to={`${base}/files/${encodeURIComponent(`automations/${s.name}/automation.md`)}`}>its file</Link>.
        </p>
      )}
      <Problem text={error} />
    </section>
  );
}

const DAYS: [string, string][] = [
  ["", "Every day"],
  ["1,2,3,4,5", "Weekdays"],
  ...["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"].map((d, i): [string, string] => [String((i + 1) % 7), d]),
];
type StartFields = { name?: string; request: string; when: Weekly | null };

function StartForm({ title, first, keep, cancel }: { title: string; first: StartFields; keep: (s: StartFields & { name: string }) => Promise<void>; cancel: () => void }) {
  const [now, set] = useState(first);
  const { busy, error, act } = useAction();
  const days = now.when?.days.join() ?? "";
  return (
    <form
      className="card"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => keep({ ...now, name: now.name ?? "" }));
      }}
    >
      <h2>{title}</h2>
      {first.name !== undefined && (
        <label className="field">
          Name
          <input value={now.name} onChange={(e) => set({ ...now, name: e.target.value })} autoFocus />
        </label>
      )}
      {now.when && (
        <div className="two">
          <label className="field">
            Day
            <select className="button" style={{ maxWidth: "none" }} value={days} onChange={(e) => set({ ...now, when: { time: now.when?.time ?? "", days: e.target.value.split(",").filter(Boolean).map(Number) } })}>
              {!DAYS.some(([d]) => d === days) && <option value={days}>{weeklySays(now.when).split(", ").slice(0, -1).join(", ")}</option>}
              {DAYS.map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Time
            <input type="time" required value={now.when.time} onChange={(e) => set({ ...now, when: { days: now.when?.days ?? [], time: e.target.value } })} />
          </label>
        </div>
      )}
      <Area label="The request it starts with" value={now.request} set={(request) => set({ ...now, request })} />
      <Problem text={error} />
      <div className="row">
        <span className="grow" />
        <button type="button" className="button" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="button main" disabled={busy || !now.request.trim() || (first.name !== undefined && !now.name?.trim())}>
          Keep
        </button>
      </div>
    </form>
  );
}

function Quality({ page, base }: Parts) {
  const start = page.starts.find((s) => s.name === page.improves?.start);
  const when = start?.cron ? fromCron(start.cron) : null;
  return (
    <>
      <section className="col" aria-label="What counts as good">
        <div>
          <h2>What counts as good</h2>
          <p className="soft">Finished work is scored on these. Tell Claude what else to look for.</p>
        </div>
        {page.scorers.length === 0 && <p>Nothing is scored yet.</p>}
        {page.scorers.map((s) => (
          <div key={s.name} className="card" style={{ gap: 4 }}>
            <strong>{s.name}</strong>
            {s.about && <span>{s.about}</span>}
            <span className="soft small">{s.labels.join(", ")}</span>
          </div>
        ))}
      </section>
      <section className="col" aria-label="It improves itself">
        <h2>{page.improves ? "It improves itself" : "It does not improve itself"}</h2>
        {page.improves ? (
          <>
            <p className="soft">
              The stage <Link to={`${base}/stages/${page.improves.stage}`}>{page.improves.stage}</Link> looks at the last 30 days, tries one change, compares it with the factory as it is, and opens a pull request. Nothing
              changes until you merge it.
            </p>
            {start && (
              <p>
                {when ? weeklySays(when) : start.title}, {start.on ? "on once the factory is saved." : "off until you turn it on, because a round costs money."} <Link to={`${base}/starts`}>Change</Link>
              </p>
            )}
          </>
        ) : (
          <p className="soft">That needs a stage that looks back at past work and a repository where it can open pull requests. If it has a repository, ask Claude to add it.</p>
        )}
      </section>
    </>
  );
}

function Save({ page, state, draft, base }: Parts & { state: AppState; draft: Draft }) {
  const { busy, error, act } = useAction();
  const { busy: adding, error: notAdded, act: add } = useAction();
  const { home, saved } = draft;
  const errors = page.faults?.filter((f) => f.severity === "error").length ?? 0;
  const place = home.kind === "github" ? [home.repo, home.folder].filter(Boolean).join("/") : home.folder;
  const here = state.factories.find((f) => (home.kind === "github" ? f.github?.repo.toLowerCase() === home.repo.toLowerCase() && f.github.folder === home.folder : f.path === home.folder));
  const secrets = [...new Set([...page.defaults.secrets, ...page.workers.flatMap((w) => w.secrets ?? [])])];
  return (
    <>
      <h1>Save {draft.name}</h1>
      {saved && (
        <section className="card good" aria-label="Saved">
          <h2>{!saved.url ? "Saved" : saved.opened ? "The pull request is open" : "The change is on GitHub"}</h2>
          {saved.url ? (
            <>
              <p>
                {saved.opened ? "Read and merge it on GitHub. " : "Estate Manager could not open the pull request itself, so open it with one click there. "}
                {here ? "Once it is merged, the factory here updates by itself, unless you turned that off." : "Once it is merged, add the factory here to use it."}
              </p>
              <Problem text={notAdded} />
              <div className="row wrap">
                <a href={saved.url} target="_blank" rel="noreferrer" className="button main">
                  {saved.opened ? "Open the pull request" : "Open it on GitHub"}
                </a>
                {here ? (
                  <Link to={`/factories/${encodeURIComponent(here.name)}`} className="button">
                    Open the factory
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="button"
                    disabled={adding}
                    onClick={() =>
                      void add(async () => {
                        const made = await call<Factory>("/factories", { github: place });
                        go(`/factories/${encodeURIComponent(made.name)}`);
                      })
                    }
                  >
                    It is merged, add it
                  </button>
                )}
              </div>
            </>
          ) : (
            here && (
              <div>
                <Link to={`/factories/${encodeURIComponent(here.name)}`} className="button">
                  Open the factory
                </Link>
              </div>
            )
          )}
        </section>
      )}
      <div>
        <Fact good={!!page.faults && !errors} title={!page.faults ? "Not checked, because the factory runtime is not running" : errors ? `${errors === 1 ? "One error is" : `${errors} errors are`} left` : "Valid Open Factory Spec"}>
          {errors ? <Link to={base}>See what is wrong</Link> : "Checked by ofr. It also runs in other programs that read the spec."}
        </Fact>
        <Fact good={!!page.improves} title={page.improves ? "It improves itself" : "It does not improve itself"}>
          <Link to={`${base}/quality`}>See how its work is judged</Link>
        </Fact>
        <Fact title={secrets.length ? `It uses ${secrets.join(", ")}` : "It uses no secrets"}>Only names are in the files. After saving, the factory&apos;s page shows which are not set.</Fact>
      </div>
      <section className="card" aria-label="Where it goes">
        <h2>{home.kind === "github" ? "What goes to GitHub" : "Where it goes"}</h2>
        <p className="mono" style={{ overflowWrap: "anywhere" }}>
          {place}
        </p>
        <p className="soft">
          {home.kind === "github"
            ? "The draft's files, and nothing of the conversation. Everyone who can read that repository can read them. Saving opens a pull request, and the factory can be used once you merge it."
            : draft.changes
              ? "Saving writes the changed files into the factory's folder. New workstreams use them."
              : "Saving writes the files into this folder and adds the factory here, ready to use. Schedules that are on begin then."}
        </p>
      </section>
      {error && (
        <pre className="error refused" role="alert">
          {error}
        </pre>
      )}
      <div className="row wrap">
        <Remove id={draft.id} />
        <span className="grow" />
        <button
          type="button"
          className="button main"
          disabled={busy || errors > 0 || !page.faults || !page.unsaved}
          onClick={() =>
            void act(async () => {
              const { factory } = await call<{ factory?: string }>(`${base}/save`, {});
              if (factory) go(`/factories/${encodeURIComponent(factory)}`);
            })
          }
        >
          {busy ? "Saving" : !page.unsaved ? "Nothing new to save" : home.kind === "folder" ? "Save it here" : saved?.opened ? "Add to the pull request" : "Open a pull request"}
        </button>
      </div>
    </>
  );
}

const Fact = ({ good, title, children }: { good?: boolean; title: string; children: ReactNode }) => (
  <div className="line">
    <Dot state={good === undefined ? "stopped" : good ? "done" : "asks"} />
    <div className="grow">
      <strong style={{ fontWeight: 600 }}>{title}</strong>
      <div className="soft small">{children}</div>
    </div>
  </div>
);

function Remove({ id }: { id: string }) {
  const [sure, setSure] = useState(false);
  const { busy, error, act } = useAction();
  if (!sure)
    return (
      <button type="button" className="button" onClick={() => setSure(true)}>
        Delete draft
      </button>
    );
  return (
    <>
      <span className="soft small">What is not saved is lost.</span>
      <button type="button" className="button" onClick={() => setSure(false)}>
        Keep
      </button>
      <button type="button" className="button" disabled={busy} onClick={() => void act(() => call(`/drafts/${id}`, undefined, "DELETE")).then((ok) => ok && go("/factories"))}>
        Delete it
      </button>
      <Problem text={error} />
    </>
  );
}
