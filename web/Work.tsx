import { useEffect, useRef, useState } from "react";
import { dollars, linkTo } from "../shared/news.ts";
import type { AppState, Delivered, FactoryCheck, FeedItem, Project, RunDetail, SpendingLimit, WorkAnswer, WorkAsk, WorkItem, WorkRun, Workstream, WorkstreamDetail } from "../shared/types.ts";
import { call, useEvents, useLive, useSeen } from "./api.ts";
import { ago, bytes, capital, clock, Composer, Dot, FeedView, Following, lasted, money, Problem, Side, Text, Top, useAction, useNow } from "./parts.tsx";
import { raised } from "./Inbox.tsx";
import { go, Link } from "./router.tsx";
import { FoundOnComputer, SecretValue, tidy } from "./Secrets.tsx";
import { answerSays } from "./Sidebar.tsx";

/** One key for each press of Start, so that a press whose answer got lost can be repeated. */
function useKey(): { key: string; renew: () => void } {
  const ref = useRef(crypto.randomUUID());
  return {
    get key() {
      return ref.current;
    },
    renew: () => {
      ref.current = crypto.randomUUID();
    },
  };
}

export function NewWorkstream({ state, project }: { state: AppState; project: Project }) {
  const draft = `new-workstream-${project.id}`;
  const [picked, setPicked] = useState(() => localStorage.getItem("estate-manager-factory") ?? "");
  const factory = state.factories.find((f) => f.name === picked) ?? state.factories[0];
  const [prompt, setPrompt] = useState(() => sessionStorage.getItem(draft) ?? "");
  const [check, setCheck] = useState<FactoryCheck | null>(null);
  const [values, setValues] = useState<Values>({});
  const { busy, error, act } = useAction();
  const start = useKey();
  useEffect(() => sessionStorage.setItem(draft, prompt), [prompt, draft]);
  // A changed request is another one.
  useEffect(() => start.renew(), [prompt, factory?.name]);
  const look = async (name: string) => {
    const found = await call<FactoryCheck>(`/factories/${encodeURIComponent(name)}/check?project=${project.id}`);
    setCheck(found);
    return found;
  };
  const saving = check?.missing.filter((m) => values[m.names[0] ?? ""]?.trim()) ?? [];
  const lacks = check?.ready === false && !check.missing.filter((m) => m.required).every((m) => saving.includes(m));
  useEffect(() => {
    setCheck(null);
    setValues({});
    if (factory) void look(factory.name).catch(() => {});
  }, [factory?.name, state.ofr]);
  return (
    <>
      <Top title="New workstream" sub={`in ${project.name}`} />
      <div className="scroll">
        <div className="middle">
          {!factory ? (
            <div className="col">
              <h1>{state.ofr === "down" ? "The factory runtime is not running" : "Add a factory first"}</h1>
              <p className="soft">
                {state.ofr === "down"
                  ? "Workstreams are done by Open Factory Runtime, which runs in the background on this computer."
                  : "A factory is a folder with Open Factory Spec files. It says which stages the work goes through and who does them."}
              </p>
              <div>
                <Link to={state.ofr === "down" ? "/setup" : "/factories"} className="button main">
                  {state.ofr === "down" ? "Check this computer" : "Add a factory"}
                </Link>
              </div>
            </div>
          ) : (
            <form
              className="col"
              style={{ gap: 24 }}
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  if (check && saving.length) {
                    for (const m of saving) {
                      const name = m.names[0] ?? "";
                      await call(`/secrets/${encodeURIComponent(name)}`, { for: m.for, value: tidy(values[name] ?? "") }, "PUT");
                    }
                    setValues({});
                    const left = await look(factory.name);
                    if (!left.ready) throw new Error("Saved, but something is still missing.");
                  }
                  const work = await call<Workstream>("/workstreams", { factory: factory.name, project: project.id, prompt, key: start.key });
                  sessionStorage.removeItem(draft);
                  go(`/p/${project.id}/w/${work.id}`);
                });
              }}
            >
              <div className="field" role="group" aria-label="Factory">
                Factory
                <div className="two" style={{ gap: 10, color: "var(--text)", fontSize: 15 }}>
                  {state.factories.map((f) => (
                    <button
                      key={f.name}
                      type="button"
                      className="pick"
                      aria-pressed={f.name === factory.name}
                      onClick={() => {
                        setPicked(f.name);
                        localStorage.setItem("estate-manager-factory", f.name);
                      }}
                    >
                      <strong>{f.name}</strong>
                      <span className="soft small">{f.description || `${f.workers} ${f.workers === 1 ? "worker" : "workers"}`}</span>
                    </button>
                  ))}
                </div>
              </div>
              <label className="field">
                What should it do?
                <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} autoFocus />
              </label>
              {check && !check.ready && <FoundOnComputer needs={check.missing.map((m) => ({ name: m.names[0] ?? "", for: m.for }))} saved={() => look(factory.name)} />}
              {check && !check.ready && <Missing factory={factory.name} check={check} values={values} change={setValues} />}
              <Problem text={error} />
              <div className="row wrap">
                <span className="soft small grow">
                  {project.repo ? `Works on ${project.repo} on GitHub.` : "This project is not on GitHub, so the factory starts without its files."}{" "}
                  {check?.taskLimitUsd != null && `Stops and asks at ${dollars(check.taskLimitUsd)}.`}{" "}
                  <Link to="/factories">Add a factory</Link>
                </span>
                <button type="submit" className="button main" disabled={busy || !prompt.trim() || lacks || state.ofr === "down"}>
                  {busy ? "Starting" : saving.length ? "Save and start" : "Start"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </>
  );
}

/** Values typed for what a factory lacks, by the first name that would do. */
type Values = Record<string, string>;

function Missing(props: { factory: string; check: FactoryCheck; values: Values; change: (v: Values) => void }) {
  const { factory, check, values, change } = props;
  const needed = check.missing.filter((m) => m.required);
  return (
    <section className="card asks" aria-label="Missing secrets">
      <h2>
        {factory} needs {needed.length === 1 ? "one thing" : `${needed.length} things`} before it can start
      </h2>
      {check.missing.map((m) => {
        const name = m.names[0] ?? "";
        return (
          <div key={name} className="col" style={{ gap: 6 }}>
            <SecretValue label={`Value for ${name}${m.required ? "" : " (optional)"}`} value={values[name] ?? ""} change={(v) => change({ ...values, [name]: v })} />
            <p className="soft small">
              {m.login
                ? "Lets factories use Claude. Make one by running claude setup-token in a terminal. All factories use it."
                : m.clones
                  ? "Only needed for a private repository. All factories use it."
                  : `${m.workers.length ? `Used by ${m.workers.join(", ")}. ` : ""}${m.for.kind === "factory" ? `Kept for ${factory} only.` : "All factories use it."}`}{" "}
              {m.error}
            </p>
          </div>
        );
      })}
      <p className="soft small">Kept on this computer and never shown again. Settings has a list of them.</p>
    </section>
  );
}

/** Reads something of a workstream, and again each time the server says that it moved. */
export function useWork<T>(id: string, path: string): { found: T | null; error: string } {
  const [found, setFound] = useState<T | null>(null);
  const [error, setError] = useState("");
  const { connections, state } = useLive();
  const known = JSON.stringify([...(state?.workstreams ?? []), ...(state?.tries ?? [])].find((w) => w.id === id));
  const reading = useRef({ now: false, again: false });
  const read = async () => {
    const r = reading.current;
    if (r.now) {
      r.again = true;
      return;
    }
    r.now = true;
    do {
      r.again = false;
      try {
        setFound(await call<T>(path));
        setError("");
      } catch (e) {
        setError((e as Error).message);
      }
    } while (r.again);
    r.now = false;
  };
  useEffect(() => void read(), [path, connections, known, state?.ofr]);
  useEvents((e) => e.type === "workstream" && e.id === id && void read(), [path]);
  return { found, error };
}

export function WorkstreamScreen({ project, id }: { project?: Project; id: string }) {
  const { found, error } = useWork<WorkstreamDetail>(id, `/workstreams/${id}`);
  const { busy, error: failed, act } = useAction();
  const again = useKey();
  useSeen(id, found?.workstream.updatedAt);
  if (!found)
    return (
      <>
        <Top title={error ? "This workstream cannot be shown" : "Opening"} />
        <div className="middle">
          <Problem text={error} />
        </div>
      </>
    );
  const { workstream: w } = found;
  const over = w.finishedAt !== undefined;
  const base = `${project ? `/p/${project.id}` : ""}/w/${id}`;
  const post = (path: string, body: unknown = {}) => call(`/workstreams/${id}/${path}`, body);
  const startOver = async () => go(linkTo(await call<Workstream>(`/workstreams/${id}/again`, { key: again.key })));
  const facts = <WorkFacts found={found} base={base} />;
  return (
    <>
      <Top title={w.title} sub={`${w.factory} factory`}>
        {!over && (
          <button type="button" className="button" disabled={busy} onClick={() => void act(() => post("stop"))}>
            {w.state === "done" ? "End" : "Stop"}
          </button>
        )}
      </Top>
      {error && <div className="banner">{error} This is how it was last seen.</div>}
      <div className="talk">
        <div className="main">
          <Following on={found}>
            <div className="feed">
              <WorkParts found={found} base={base} again={startOver} />
              <Side inside>{facts}</Side>
            </div>
          </Following>
          <div className="bottom">
            <Problem text={failed} />
            {!over && (
              <Composer label={w.state === "done" ? "Ask for a change" : "Message the foreman"} draft={`work-${id}`} send={(text) => post("messages", { text })} />
            )}
          </div>
        </div>
        <Side>{facts}</Side>
      </div>
    </>
  );
}

/** What happened in a workstream, and what it asks. */
export function WorkParts({ found, base, again }: { found: WorkstreamDetail; base: string; again: () => unknown }) {
  const { workstream: w, stages, items, runs, delivered, links } = found;
  const now = useNow();
  const { busy, error, act } = useAction();
  const id = w.id;
  const over = w.finishedAt !== undefined;
  const post = (path: string, body: unknown) => call(`/workstreams/${id}/${path}`, body);
  const cut = runs.findLast((r) => r.state === "failed" && r.stage) ?? runs.findLast((r) => r.state === "failed");
  return (
    <>
      {stages.length > 0 && (
        <div className="chips" role="group" aria-label="Stages">
          {stages.map((s) => (
            <span key={s.name} className={`chip ${s.state}`}>
              {{ done: "✓ ", now: "Now: ", waits: "Waiting: ", cut: "Cut off: ", later: "" }[s.state]}
              {s.name}
            </span>
          ))}
        </div>
      )}
      {w.startedBy && (
        <p className="soft small">
          Started by {w.startedBy} at {clock(w.createdAt)}
        </p>
      )}
      {items.map((i) => (
        <Item key={i.id} item={i} now={now} base={base} />
      ))}
      {(delivered.length > 0 || (links.length > 0 && w.state === "done")) && (
        <Handed work={id} done={w.state === "done"} delivered={delivered} links={w.state === "done" ? links : []} />
      )}
      {w.queued && <p className="soft small" role="status">{capital(w.queued)}.</p>}
      {w.asks.map((a) => (a.limit ? (
        <LimitReached key={a.id} limit={a.limit} factory={w.factory} answer={(x) => post(`asks/${a.id}`, x)} />
      ) : a.kind === "retry" ? (
        <CutOff key={a.id} ask={a} answer={(x) => post(`asks/${a.id}`, x)} />
      ) : (
        <Ask key={a.id} ask={a} answer={(x) => post(`asks/${a.id}`, x)} />
      )))}
      {over && (w.state === "interrupted" || w.state === "failed") && (
        <section className="card cut" aria-label={w.state === "interrupted" ? "Interrupted" : "Failed"}>
          <h2>{w.state === "interrupted" ? `Interrupted${cut?.stage ? ` during ${cut.stage}` : ""}` : "This did not work out"}</h2>
          <p className="soft">
            {w.state === "interrupted"
              ? "The computer or the factory runtime stopped while this was working. Starting over begins with the first stage."
              : capital(w.about)}
          </p>
          <div className="row wrap">
            <button type="button" className="button main" disabled={busy} onClick={() => void act(async () => again())}>
              Start over
            </button>
            {cut && (
              <Link to={`${base}/r/${cut.id}`} className="button">
                Open the run
              </Link>
            )}
          </div>
        </section>
      )}
      {w.state === "stopped" && <p className="soft small">Stopped {w.finishedAt && ago(w.finishedAt, now)}</p>}
      <Problem text={error} />
    </>
  );
}

export function WorkFacts({ found: { workstream: w, runs }, base }: { found: WorkstreamDetail; base: string }) {
  return (
    <>
      <dl className="pairs">
        <dt>Started</dt>
        <dd>{when(w.createdAt)}</dd>
        {w.finishedAt && (
          <>
            <dt>Finished</dt>
            <dd>{when(w.finishedAt)}</dd>
          </>
        )}
        <dt>Spent</dt>
        <dd>
          {money(w.spentUsd)}
          {w.limitUsd !== undefined && ` of ${dollars(w.limitUsd)}`}
        </dd>
      </dl>
      <div>
        <h2>Runs</h2>
        {runs.map((r) => (
          <Link key={r.id} to={`${base}/r/${r.id}`} className="run">
            <Dot state={r.state === "waits" ? "asks" : r.state} />
            <span className="grow">{r.stage ?? r.worker}</span>
            <span className="soft small">{runSays(r)}</span>
          </Link>
        ))}
      </div>
    </>
  );
}

const when = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString()
    ? clock(iso)
    : new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const runSays = (r: WorkRun) => (r.reason?.startsWith("interrupted") ? "interrupted" : r.state === "done" ? money(r.spentUsd) : { working: "working", queued: "waits for room", waits: "waiting", interrupted: "interrupted", failed: "failed", stopped: "stopped" }[r.state]);

function Item({ item, now, base }: { item: WorkItem; now: number; base: string }) {
  if (item.kind === "me") return <div className="me">{item.text}</div>;
  if (item.kind === "note") return <p className="soft small">{item.text}</p>;
  if (item.kind === "foreman")
    return (
      <div>
        <div className="soft small" style={{ fontWeight: 600 }}>
          Foreman
        </div>
        <Text>{item.text}</Text>
      </div>
    );
  const time = lasted(item.startedAt, item.finishedAt ?? now);
  return (
    <section className={`card ${item.state === "now" ? "now" : item.state === "cut" ? "cut" : ""}`} style={{ gap: 7 }} aria-label={item.stage}>
      <div className="row">
        <h2 className="grow">{item.stage}</h2>
        <span className="soft small">
          {{ done: `done in ${time}`, now: `working, ${time}`, waits: "waits for you", cut: "cut off", later: "" }[item.state]}
        </span>
      </div>
      {item.latest.length > 0 && <Latest items={item.latest} />}
      {item.outputs && <Outputs text={item.outputs} />}
      {item.run && (
        <Link to={`${base}/r/${item.run}`} style={{ fontSize: 14 }}>
          Open the full run
        </Link>
      )}
    </section>
  );
}

/** The last steps in one line each. The full run has the rest. */
const Latest = ({ items }: { items: FeedItem[] }) => (
  <div className="tools" style={{ gap: 2 }}>
    {items.map((i) =>
      i.kind === "tool" ? (
        <div key={i.id} className="tool">
          <div className="head">
            <span className={i.state}>{i.name}</span>
            <span className="target">{i.target.split("\n")[0]}</span>
          </div>
        </div>
      ) : (
        <Text key={i.id}>{i.text.length > 400 ? `${i.text.slice(0, 400).trimEnd()}...` : i.text}</Text>
      ),
    )}
  </div>
);

/** The files and links that agents handed over, and pull requests that they only named. */
function Handed({ work, done, delivered, links }: { work: string; done: boolean; delivered: Delivered[]; links: string[] }) {
  const file = (d: Delivered) => `/api/workstreams/${work}/files/${d.id}`;
  return (
    <section className={`card ${done ? "good" : ""}`} aria-label="Delivered">
      <h2>{done ? "Delivered" : "Delivered so far"}</h2>
      {delivered.map((d) => (
        <div key={d.id} className="handed" role="group" aria-label={d.title}>
          {d.file?.shows === "picture" && (
            <a href={`${file(d)}?show`} target="_blank" rel="noreferrer" className="picture">
              <img src={`${file(d)}?show`} alt={d.title} loading="lazy" />
            </a>
          )}
          <div className="row wrap">
            <div className="grow">
              <strong>{d.title}</strong>
              <div className="soft small">
                {d.file ? `${d.file.name}, ${bytes(d.file.size)}` : d.url && new URL(d.url).host}
                {d.versions > 1 && `, version ${d.versions}`}
              </div>
            </div>
            {(d.url || d.file?.shows) && (
              <a className="button" href={d.url ?? `${file(d)}?show`} target="_blank" rel="noreferrer">
                Open
              </a>
            )}
            {d.file && (
              <a className="button" href={file(d)} download={d.file.name}>
                Download
              </a>
            )}
          </div>
        </div>
      ))}
      {links.length > 0 && (
        <div className="row wrap">
          {links.map((l) => (
            <a key={l} className="button" href={l} target="_blank" rel="noreferrer">
              Pull request {l.split("/").at(-1)}
            </a>
          ))}
        </div>
      )}
    </section>
  );
}

/** What a stage handed over: the start of it, and the whole on request. */
function Outputs({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const long = text.length > 600 || text.split("\n").length > 10;
  const start = text.split("\n").slice(0, 10).join("\n").slice(0, 600);
  return (
    <>
      <Text>{long && !whole ? `${start.trimEnd()}...` : text}</Text>
      {long && (
        <button type="button" className="link" onClick={() => setWhole(!whole)}>
          {whole ? "Show less" : "Read it all"}
        </button>
      )}
    </>
  );
}


/** Work that waits because it, or its factory this month, has spent its limit. */
function LimitReached({ limit, factory, answer }: { limit: SpendingLimit; factory: string; answer: (a: WorkAnswer) => Promise<unknown> }) {
  const [text, setText] = useState(String(raised(limit)));
  const { busy, error, act } = useAction();
  const next = Number(text.replace(/^\s*\$/, "") || NaN);
  const month = limit.on === "month";
  return (
    <form
      className="card asks"
      aria-label="Spending limit"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => answer({ choice: "raise", limitUsd: next }));
      }}
    >
      <h2>{month ? `${factory} has reached its ${dollars(limit.limitUsd)} limit for this month. Keep going?` : `This has reached its ${dollars(limit.limitUsd)} limit. Keep going?`}</h2>
      <p className="soft">
        Spent {money(limit.spentUsd)}. {month && `A new limit holds for all of ${factory}'s work. `}If you stop, what it has already pushed stays.
      </p>
      <div className="row wrap" style={{ alignItems: "flex-end" }}>
        <label className="field" style={{ width: 130 }}>
          New limit, in $
          <input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit" className="button main" disabled={busy || !(next > limit.spentUsd)}>
          {next > limit.spentUsd ? `Raise to ${dollars(next)}` : "Raise"}
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => void act(() => answer({ choice: "stop" }))}>
          Stop here
        </button>
      </div>
      <Problem text={error} />
    </form>
  );
}

/** Work that stopped before its end. ofrd says why, and goes on only when told to. */
function CutOff({ ask, answer }: { ask: WorkAsk; answer: (a: WorkAnswer) => Promise<unknown> }) {
  const [text, setText] = useState("");
  const { busy, error, act } = useAction();
  const send = (choice: string) => void act(() => answer({ choice, ...(text.trim() && { text }) }));
  return (
    <section className="card cut" aria-label="Interrupted">
      <h2>Interrupted{ask.stage && ` during ${ask.stage}`}</h2>
      <p className="soft">
        {ask.prompt.startsWith("interrupted") ? "The computer or the factory runtime stopped while this was working." : capital(ask.prompt)} Trying again goes on from
        where it stopped.
      </p>
      <textarea
        className="ask-text"
        rows={2}
        aria-label="Anything it should know? (optional)"
        placeholder="Anything it should know? (optional)"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="row wrap">
        <button type="button" className="button main" disabled={busy} onClick={() => send("retry")}>
          Try again
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => send("stop")}>
          Stop here
        </button>
      </div>
      {/secret/i.test(ask.prompt) && (
        <p className="small">
          <Link to="/settings/secrets">Set the secret</Link>, then try again. Nothing has to restart.
        </p>
      )}
      <Problem text={error} />
    </section>
  );
}

function Ask({ ask, answer }: { ask: WorkAsk; answer: (a: WorkAnswer) => Promise<unknown> }) {
  // Every answer but the first may need an explanation.
  const [explaining, setExplaining] = useState<string | null>(null);
  const [text, setText] = useState("");
  const { busy, error, act } = useAction();
  const choices = ask.choices;
  const [first, ...others] = choices;
  const send = (a: WorkAnswer) => void act(() => answer(a));
  const field = explaining !== null || !first;
  const { proposal } = ask;
  const [limit, setLimit] = useState(proposal?.limitUsd === undefined ? "" : String(proposal.limitUsd));
  const limitUsd = Number(limit.replace(/^\s*\$/, "") || NaN);
  const approves = proposal !== undefined && first === proposal.approve;
  const bad = approves && (limit.trim() ? !(limitUsd > 0) : proposal.limitUsd !== undefined);
  return (
    <section className="card asks" aria-label="Question">
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 300 }}>
          <div className={ask.prompt.length < 120 ? "ask-prompt" : ""}>
            <Text>{ask.prompt}</Text>
          </div>
          {ask.note && <Text>{ask.note}</Text>}
          {!first && ask.hint && <p className="soft small">{ask.hint}</p>}
          {approves && explaining === null && (
            <label className="field" style={{ width: 260, marginTop: 14 }}>
              Limit for the {proposal.tasks} tasks together, in $
              <input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
            </label>
          )}
        </div>
        {explaining === null && first && (
          <div className="row wrap" style={{ gap: 10 }}>
            {others.map((c) => (
              <button key={c} type="button" className="button" disabled={busy} onClick={() => setExplaining(c)}>
                {answerSays(c)}
              </button>
            ))}
            <button type="button" className="button main" disabled={busy || bad} onClick={() => send({ choice: first, ...(approves && limit.trim() && { limitUsd }) })}>
              {answerSays(first)}
            </button>
          </div>
        )}
      </div>
      {field && (
        <form
          className="col"
          style={{ gap: 10 }}
          onSubmit={(e) => {
            e.preventDefault();
            send({ ...(explaining !== null && { choice: explaining }), text });
          }}
        >
          <textarea
            className="ask-text"
            rows={3}
            aria-label={explaining === "changes" ? "What should change?" : "Your answer"}
            placeholder={explaining === "changes" ? "What should change?" : "Your answer"}
            value={text}
            autoFocus={explaining !== null}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row">
            <span className="grow" />
            {explaining !== null && (
              <button type="button" className="button" onClick={() => setExplaining(null)}>
                Back
              </button>
            )}
            <button type="submit" className="button main" disabled={busy || ((explaining === null || explaining === "changes") && !text.trim())}>
              {explaining ? answerSays(explaining) : "Send"}
            </button>
          </div>
        </form>
      )}
      <Problem text={error} />
    </section>
  );
}

export function RunScreen({ project, work, id }: { project?: Project; work: string; id: string }) {
  const { found, error } = useWork<RunDetail>(work, `/workstreams/${work}/runs/${id}`);
  const draft = found?.workstream.draft;
  const back = (
    <Link to={draft ? `/drafts/${draft}/try/${work}` : `${project ? `/p/${project.id}` : ""}/w/${work}`} className="button">
      {draft ? "Back to the try" : "Back to the workstream"}
    </Link>
  );
  if (!found)
    return (
      <>
        <Top title={error ? "This run cannot be shown" : "Opening"}>{back}</Top>
        <div className="middle">
          <Problem text={error} />
        </div>
      </>
    );
  const { run, workstream, feed, model } = found;
  const files = [...new Set(feed.flatMap((i) => (i.kind === "tool" && (i.name === "Edit" || i.name === "Write") && i.state === "done" ? [i.target] : [])))];
  const facts = (
    <>
      <dl className="pairs">
        <dt>Worker</dt>
        <dd>{run.worker}</dd>
        {model && (
          <>
            <dt>Model</dt>
            <dd>{model}</dd>
          </>
        )}
        <dt>Started</dt>
        <dd>{when(run.startedAt)}</dd>
        <dt>Spent</dt>
        <dd>{money(run.spentUsd)}</dd>
      </dl>
      {files.length > 0 && (
        <div>
          <h2>Files changed</h2>
          {files.map((f) => (
            <div key={f} className="mono soft" style={{ overflowWrap: "anywhere" }}>
              {f}
            </div>
          ))}
        </div>
      )}
    </>
  );
  return (
    <>
      <Top title={run.stage ?? run.worker} sub={`${workstream.title}, ${workstream.factory} factory`}>
        {back}
      </Top>
      <div className="talk">
        <div className="main">
          <Following on={found}>
            <div className="feed">
              {feed.length === 0 && <p className="soft">Nothing happened yet.</p>}
              <FeedView items={feed} />
              {run.state === "working" && (
                <p className="row soft small" style={{ gap: 8 }} role="status">
                  <Dot state="working" /> Working
                </p>
              )}
              <Side inside>{facts}</Side>
            </div>
          </Following>
          {!draft && <div className="bottom soft small">To steer this run, message the foreman in the workstream.</div>}
        </div>
        <Side>{facts}</Side>
      </div>
    </>
  );
}
