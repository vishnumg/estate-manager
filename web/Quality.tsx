import { useEffect, useState } from "react";
import { dollars } from "../shared/news.ts";
import { fromCron, weeklySays } from "../shared/schedule.ts";
import type { AppState, NewTestTask, QualityView, Round, RoundPage, Tally, TestTask } from "../shared/types.ts";
import { call } from "./api.ts";
import { ago, Dot, money, Problem, Text, useAction, useNow, useRead } from "./parts.tsx";
import { go, Link } from "./router.tsx";
import { FolderPicker } from "./Start.tsx";

const of = (t: Tally) => `${t.passes} of ${t.runs}`;
const SAYS: Record<Round["state"], string> = {
  working: "Looks for something to change",
  comparing: "Compares both versions",
  asks: "Waits for an answer",
  waits: "Waiting for you",
  adopted: "Adopted",
  dropped: "Dropped",
  nothing: "Changed nothing",
  failed: "Did not work out",
};
const DOT: Partial<Record<Round["state"], string>> = { working: "working", comparing: "working", asks: "asks", waits: "asks", adopted: "done", failed: "failed" };
const titleOf = (r: Round) => `Round ${r.number}${r.title && `: ${r.title}`}`;

type Part = { view: QualityView; name: string; read: () => Promise<void> };

/** How good a factory's work is, and how the factory gets better. */
export function Quality({ state, name }: { state: AppState; name: string }) {
  const base = `/factories/${encodeURIComponent(name)}`;
  const mine = state.workstreams.filter((w) => w.factory === name).map((w) => `${w.id}${w.state}`);
  const { found: view, error, read } = useRead<QualityView>(`${base}/quality`, [state.ofr, mine.join()]);
  const isBusy = view?.rounds.some((r) => r.state === "working" || r.state === "comparing") || view?.starting;
  useEffect(() => {
    if (!isBusy) return;
    const timer = setInterval(() => void read(), 3_000);
    return () => clearInterval(timer);
  }, [isBusy]);
  if (!view) return <div className="middle">{state.ofr === "up" && <Problem text={error} />}</div>;
  const part = { view, name, read };
  const better = view.rounds.find((r) => r.state === "waits");
  return (
    <div className="scroll">
      <div className="page" style={{ gap: 32 }}>
        {error && state.ofr === "up" && <Problem text={error} />}
        {better && (
          <section className="card asks" aria-label="Waiting for you">
            <h2>{verdict(better)}</h2>
            {better.passed && (
              <p className="soft">
                It passed {of(better.passed.changed)} test runs. The current version passed {better.passed.current.passes}.
              </p>
            )}
            <div>
              <Link to={`${base}/quality/${better.id}`} className="button main">
                Compare
              </Link>
            </div>
          </section>
        )}
        <section className="col" style={{ gap: 12 }} aria-label="How the last work went">
          <h2>How the last work went</h2>
          {view.scorers.length === 0 && <p className="soft">Nothing judges this factory&apos;s work yet. Change it with Claude to add a scorer.</p>}
          {view.scorers.map((s) => (
            <div key={s.name} className="card" style={{ gap: 6 }}>
              <strong>{s.name}</strong>
              {s.about && <span className="soft small">{s.about}</span>}
              {s.results.length ? (
                <div className="row wrap" style={{ gap: 18 }}>
                  {s.results.map((r) => (
                    <span key={r.label} className="row" style={{ gap: 8 }}>
                      <Dot state={r.passed ? "done" : "failed"} />
                      {r.label}: {r.count} of {s.results.reduce((sum, x) => sum + x.count, 0)}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="soft small">Has judged nothing yet.</span>
              )}
            </div>
          ))}
        </section>
        <Tests {...part} state={state} />
        <Rounds {...part} />
      </div>
    </div>
  );
}

function verdict(r: Round): string {
  if (!r.passed) return `Round ${r.number} waits for you`;
  const { current, changed } = r.passed;
  return `Round ${r.number} ${changed.passes > current.passes ? "found a better version" : changed.passes === current.passes ? "found a version that is as good" : "tried a version that is worse"}`;
}

function Tests({ view, name, read, state }: Part & { state: AppState }) {
  const [open, setOpen] = useState<TestTask | "new" | "folder" | null>(null);
  const close = () => setOpen(null);
  const done = async () => (await read(), close());
  const [folder, setFolder] = useState("");
  const { busy, error, act } = useAction();
  return (
    <section className="col" style={{ gap: 12 }} aria-label="Test tasks">
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 260 }}>
          <h2>Test tasks</h2>
          <p className="soft small">Each round runs the old and the new version on these, three times each. The worker that makes the change never sees the hidden ones.</p>
        </div>
        {open !== "new" && (
          <button type="button" className="button" onClick={() => setOpen("new")}>
            Add a test task
          </button>
        )}
      </div>
      {view.unread && <Problem text={`The test tasks in ${view.unread} could not be read.`} />}
      {open === "new" && <TestForm name={name} state={state} close={close} done={done} />}
      {view.tests.length === 0 && open !== "new" && <p>There are none yet. A round needs at least one visible and one hidden one.</p>}
      <div>
        {view.tests.map((t) =>
          open === t ? (
            <TestForm key={`${t.hidden}${t.id}`} name={name} state={state} was={t} close={close} done={done} />
          ) : (
            <div key={`${t.hidden}${t.id}`} className="line" role="group" aria-label={t.title}>
              <span className="grow">
                <span style={{ display: "block" }}>{t.title}</span>
                <span className="soft small">
                  {t.hidden ? "Hidden" : "Visible"}
                  {t.now && `, the current version passed ${of(t.now)}`}
                </span>
              </span>
              <button type="button" className="button" onClick={() => setOpen(t)}>
                Change
              </button>
            </div>
          ),
        )}
      </div>
      {open === "folder" ? (
        <form
          className="card"
          aria-label="Folder with test tasks"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await call(`/factories/${encodeURIComponent(name)}/tests-folder`, { folder }, "PUT");
              await done();
            });
          }}
        >
          <p className="soft small">
            Choose a folder outside the factory that holds a folder <code>visible</code> and a folder <code>hidden</code>, each with <code>benchmarks</code> in it.
          </p>
          <FolderPicker value={view.folder ?? ""} pick={setFolder} />
          <Problem text={error} />
          <div className="row">
            <span className="grow" />
            <button type="button" className="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="button main" disabled={busy || !folder}>
              Use this folder
            </button>
          </div>
        </form>
      ) : (
        <p className="soft small">
          {view.folder ? `Kept in ${view.folder} on this computer, never in the factory. ` : "They are kept on this computer, never in the factory. "}
          <button type="button" className="link" style={{ fontSize: "inherit" }} onClick={() => setOpen("folder")}>
            {view.folder ? "Use another folder" : "Use a folder that you have"}
          </button>
        </p>
      )}
    </section>
  );
}

const EMPTY: NewTestTask = { title: "", request: "", good: "", answer: "", hidden: false, repos: [] };

function TestForm({ name, state, was, close, done }: { name: string; state: AppState; was?: TestTask; close: () => void; done: () => Promise<void> }) {
  const [task, setTask] = useState<NewTestTask>(was ?? EMPTY);
  const [removing, setRemoving] = useState(false);
  const { busy, error, act } = useAction();
  const change = (c: Partial<NewTestTask>) => setTask((t) => ({ ...t, ...c }));
  const path = `/factories/${encodeURIComponent(name)}/tests`;
  const { title, request, good, answer, hidden, repos } = task;
  const save = () =>
    act(async () => {
      const wanted = { title, request, good, answer, hidden, repos };
      if (was) await call(path, { was: { id: was.id, hidden: was.hidden }, task: wanted }, "PUT");
      else await call(path, wanted);
      await done();
    });
  const past = state.workstreams.filter((w) => w.factory === name);
  return (
    <form
      className="card"
      aria-label={was ? `Test task ${was.title}` : "New test task"}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {!was && past.length > 0 && (
        <label className="field">
          Take it from a past workstream
          <select className="button" style={{ maxWidth: "none" }} defaultValue="" onChange={(e) => e.target.value && void act(async () => change(await call<Partial<NewTestTask>>(`/workstreams/${e.target.value}/start`)))}>
            <option value="">Write a new one</option>
            {past.map((w) => (
              <option key={w.id} value={w.id}>
                {w.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        Name
        <input value={title} onChange={(e) => change({ title: e.target.value })} autoFocus />
      </label>
      <label className="field">
        Request
        <textarea value={request} onChange={(e) => change({ request: e.target.value })} />
      </label>
      <label className="field">
        What a good result has
        <textarea value={good} onChange={(e) => change({ good: e.target.value })} placeholder="Ten pages. Every page opens and has no broken lines." />
      </label>
      <label className="field">
        What to answer when it asks
        <input value={answer} onChange={(e) => change({ answer: e.target.value })} placeholder="approved" />
      </label>
      {repos.length > 0 && <p className="soft small">Starts from {repos.map((r) => r.replace(/^github\.com:/, "").replace(/@(.{7}).*/, " at $1")).join(" and ")}.</p>}
      <label className="row" style={{ gap: 12 }}>
        <input type="checkbox" checked={hidden} onChange={(e) => change({ hidden: e.target.checked })} />
        Hide it from the worker that makes the change
      </label>
      <Problem text={error} />
      <div className="row wrap">
        {was && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => (removing ? void act(async () => (await call(path, { was: { id: was.id, hidden: was.hidden } }, "DELETE"), await done())) : setRemoving(true))}
          >
            {removing ? "Remove it for good" : "Remove"}
          </button>
        )}
        <span className="grow" />
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="button main" disabled={busy || !title.trim() || !request.trim() || !good.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}

function Rounds({ view, name, read }: Part) {
  const now = useNow();
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [limit, setLimit] = useState<string | null>(null);
  const { busy, error, act } = useAction();
  const base = `/factories/${encodeURIComponent(name)}`;
  const { improves } = view;
  const ready = view.tests.some((t) => t.hidden) && view.tests.some((t) => !t.hidden);
  const runs = view.starting || view.rounds.some((r) => ["working", "comparing", "asks"].includes(r.state));
  const when = improves?.start?.cron ? fromCron(improves.start.cron) : null;
  const usd = limit?.trim() ? Number(limit.trim().replace(/^\$/, "")) : null;
  const start = () =>
    act(async () => {
      await call(`${base}/rounds`, { key });
      setKey(crypto.randomUUID());
      await read();
    });
  return (
    <section className="col" style={{ gap: 12 }} aria-label="Improvement rounds">
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 260 }}>
          <h2>Improvement rounds</h2>
          <p className="soft small">
            {!improves
              ? "This factory has no stage that improves it. Change it with Claude to add one."
              : "A round looks at the last 30 days, tries one change, compares it on the test tasks and opens a pull request. Nothing changes until you adopt it."}
          </p>
        </div>
        {improves && view.canRun && (
          <button type="button" className="button main" disabled={busy || !ready || !!runs} onClick={() => void start()}>
            {runs ? "One is working" : "Start one now"}
          </button>
        )}
      </div>
      {!view.canRun && <p>This version of the factory runtime has no rounds yet. Update it with ./install.sh.</p>}
      {improves && view.canRun && !ready && <p className="soft">Add at least one visible and one hidden test task first.</p>}
      <Problem text={error} />
      {improves && (
        <div>
          <div className="line">
            <span className="grow">
              By itself
              <span className="soft small" style={{ display: "block" }}>
                {!improves.start ? "Nothing starts it." : `${when ? weeklySays(when) : improves.start.title}${improves.start.on ? "" : ", off"}`}
              </span>
            </span>
            <Link to={`${base}/starts`}>Change</Link>
          </div>
          {limit === null ? (
            <div className="line">
              <span className="grow">
                {view.roundLimitUsd === null ? "No limit for a round" : `At most ${dollars(view.roundLimitUsd)} for the test runs of a round`}
                <span className="soft small" style={{ display: "block" }}>
                  At the limit, the round ends without a result. This is apart from the limits in Spending.
                </span>
              </span>
              <button type="button" className="link" onClick={() => setLimit(String(view.roundLimitUsd ?? ""))}>
                Change
              </button>
            </div>
          ) : (
            <form
              className="line"
              aria-label="Limit of a round"
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  await call(`${base}/round-limit`, { usd }, "PUT");
                  await read();
                  setLimit(null);
                });
              }}
            >
              <label className="grow row wrap">
                <span className="grow">Limit for the test runs of a round, in $</span>
                <input className="amount" inputMode="decimal" placeholder="None" value={limit} onChange={(e) => setLimit(e.target.value)} autoFocus />
              </label>
              <button type="submit" className="button main" disabled={busy || (usd !== null && !(usd > 0))}>
                Save
              </button>
            </form>
          )}
        </div>
      )}
      <div>
        {view.starting && (
          <Link to={`/w/${view.starting}`} className="line">
            <Dot state="working" />
            <span className="grow">Round {view.rounds.length + 1} is starting</span>
          </Link>
        )}
        {view.rounds.map((r) => (
          <Link key={r.id} to={`${base}/quality/${r.id}`} className="line">
            <Dot state={DOT[r.state] ?? "stopped"} />
            <span className="grow">
              <span style={{ display: "block" }}>{titleOf(r)}</span>
              <span className="soft small">
                {[SAYS[r.state], r.progress && `${r.progress.done} of ${r.progress.all} test runs`, r.passed && `${of(r.passed.changed)}, was ${of(r.passed.current)}`, ago(r.startedAt, now)].filter(Boolean).join(", ")}
              </span>
            </span>
            <span className="soft small">{money(r.spentUsd)}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

const time = (seconds: number) => (seconds < 90 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`);

/** One round: what it changes, and how both versions did. */
export function RoundScreen({ name, id }: { name: string; id: string }) {
  const { found: r, error, read } = useRead<RoundPage>(`/rounds/${encodeURIComponent(id)}`, []);
  const back = `/factories/${encodeURIComponent(name)}/quality`;
  const { busy, error: notDone, act } = useAction();
  const [dropping, setDropping] = useState(false);
  const [why, setWhy] = useState("");
  const isBusy = r?.state === "working" || r?.state === "comparing";
  useEffect(() => {
    if (!isBusy) return;
    const timer = setInterval(() => void read(), 5_000);
    return () => clearInterval(timer);
  }, [isBusy]);
  if (!r) return <div className="middle">{error && <Problem text={error} />}</div>;
  const decide = r.canDecide;
  return (
    <div className="scroll">
      <div className="page" style={{ gap: 28 }}>
        <div className="col" style={{ gap: 8 }}>
          <Link to={back} className="small">
            All rounds
          </Link>
          <h1>{titleOf(r)}</h1>
          <p className="row wrap soft small" style={{ gap: 10 }}>
            <Dot state={DOT[r.state] ?? "stopped"} />
            <span>
              {SAYS[r.state]}
              {r.progress && `, ${r.progress.done} of ${r.progress.all} test runs are judged`}. Its test runs cost {money(r.spentUsd)}.
            </span>
            <Link to={`/w/${r.id}`}>See its work</Link>
            {r.url && (
              <a href={r.url} target="_blank" rel="noreferrer">
                Open the pull request
              </a>
            )}
          </p>
        </div>
        {r.state === "asks" && (
          <div>
            <Link to={`/w/${r.id}`} className="button main">
              Read the question
            </Link>
          </div>
        )}
        {r.error && <Problem text={`There is no comparison. ${r.error}`} />}
        {r.why && <Text>{r.why}</Text>}
        {r.passed && (
          <dl className="numbers">
            <Figure says="Passed" now={of(r.passed.changed)} was={of(r.passed.current)} />
            {r.cost && <Figure says="Average cost" now={money(r.cost.changed.usd)} was={money(r.cost.current.usd)} />}
            {r.cost && <Figure says="Average time" now={time(r.cost.changed.seconds)} was={time(r.cost.current.seconds)} />}
          </dl>
        )}
        {r.passed && r.tests.length > 0 && (
          <div style={{ overflowX: "auto" }}>
            <table className="runs few">
              <thead>
                <tr>
                  <th>Test task</th>
                  <th>Current version</th>
                  <th>New version</th>
                </tr>
              </thead>
              <tbody>
                {r.tests.map((t, i) => (
                  <tr key={i}>
                    <td>
                      {t.title}
                      {t.hidden && <span className="soft small">, hidden</span>}
                    </td>
                    <td>{of(t.current)}</td>
                    <td>{of(t.changed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {r.diff.length > 0 && (
          <section className="col" style={{ gap: 10 }} aria-label="What changes">
            <h2>What changes</h2>
            {r.diff.map((f) => (
              <div key={f.path}>
                <code className="small">{f.path}</code>
                <div className="diff">
                  {f.lines.map((l, i) => (
                    <div key={i} className={l.sign === "+" ? "plus" : l.sign === "-" ? "minus" : ""}>
                      {l.sign} {l.text}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}
        {decide && (
          <section className="card asks" aria-label="Decide">
            {!decide.isCompared && <p>The pull request was changed after the comparison, so the numbers above are not about what it holds now.</p>}
            {dropping ? (
              <label className="field">
                Why? Later rounds read this.
                <input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="It costs too much for what it gains" autoFocus />
              </label>
            ) : (
              <p>Adopting merges the pull request. New workstreams then use the new version.</p>
            )}
            <Problem text={notDone} />
            <div className="row">
              <span className="grow" />
              {dropping && (
                <button type="button" className="button" onClick={() => setDropping(false)}>
                  Cancel
                </button>
              )}
              <button type="button" className="button" disabled={busy} onClick={() => (dropping ? void act(async () => (await call(`/rounds/${r.id}/drop`, { why }), go(back))) : setDropping(true))}>
                Drop it
              </button>
              {!dropping && (
                <button type="button" className="button main" disabled={busy} onClick={() => void act(async () => (await call(`/rounds/${r.id}/adopt`, { head: decide.head }), await read()))}>
                  {busy ? "Merging" : "Adopt"}
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

const Figure = ({ says, now, was }: { says: string; now: string; was: string }) => (
  <div>
    <dt>{says}</dt>
    <dd>
      <span className="figure">{now}</span>
      <span className="soft small">was {was}</span>
    </dd>
  </div>
);
