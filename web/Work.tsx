import { useEffect, useRef, useState } from "react";
import type { AppState, FactoryCheck, FeedItem, Project, RunDetail, WorkAnswer, WorkAsk, WorkItem, WorkRun, Workstream, WorkstreamDetail } from "../shared/types.ts";
import { call, useEvents, useLive } from "./api.ts";
import { ago, capital, clock, Command, Composer, Dot, FeedView, Following, lasted, money, Problem, Side, Text, Top, useAction, useNow } from "./parts.tsx";
import { go, Link } from "./router.tsx";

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
  const { busy, error, act } = useAction();
  const start = useKey();
  useEffect(() => sessionStorage.setItem(draft, prompt), [prompt, draft]);
  // A changed request is another one.
  useEffect(() => start.renew(), [prompt, factory?.name]);
  const look = async (name: string) => setCheck(await call<FactoryCheck>(`/factories/${encodeURIComponent(name)}/check?project=${project.id}`));
  useEffect(() => {
    setCheck(null);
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
              {check && !check.ready && <Missing factory={factory.name} check={check} again={() => look(factory.name)} />}
              <Problem text={error} />
              <div className="row wrap">
                <span className="soft small grow">
                  {project.repo ? `Works on ${project.repo} on GitHub.` : "This project is not on GitHub, so the factory starts without its files."}{" "}
                  <Link to="/factories">Add a factory</Link>
                </span>
                <button type="submit" className="button main" disabled={busy || !prompt.trim() || check?.ready === false || state.ofr === "down"}>
                  {busy ? "Starting" : "Start"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </>
  );
}

function Missing({ factory, check, again }: { factory: string; check: FactoryCheck; again: () => Promise<unknown> }) {
  const { busy, error, act } = useAction();
  return (
    <section className="card asks" aria-label="Missing secrets">
      <h2>
        {factory} needs {check.missing.length === 1 ? "one thing" : `${check.missing.length} things`} before it can start
      </h2>
      {check.missing.map((m) => {
        const name = m.names[0] ?? "";
        return (
          <div key={name} className="col" style={{ gap: 6 }}>
            <p className="soft small">
              {m.login
                ? "A token of its own, so that factories can use Claude. Make one with claude setup-token, and give it to the first command below."
                : `${name}${m.workers.length ? `, used by ${m.workers.join(", ")}` : ""}. The command asks for the value, which stays on this computer.`}
              {m.error && ` ${m.error}`}
            </p>
            <Command>{`ofrd-service secret set ${name}`}</Command>
          </div>
        );
      })}
      <Command>ofrd-service restart</Command>
      <Problem text={error} />
      <div>
        <button type="button" className="button" disabled={busy} onClick={() => void act(again)}>
          Check again
        </button>
      </div>
    </section>
  );
}

/** Reads something of a workstream, and again each time the server says that it moved. */
function useWork<T>(id: string, path: string): { found: T | null; error: string } {
  const [found, setFound] = useState<T | null>(null);
  const [error, setError] = useState("");
  const { connections, state } = useLive();
  const known = JSON.stringify(state?.workstreams.find((w) => w.id === id));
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

export function WorkstreamScreen({ project, id }: { project: Project; id: string }) {
  const { found, error } = useWork<WorkstreamDetail>(id, `/workstreams/${id}`);
  const now = useNow();
  const { busy, error: failed, act } = useAction();
  const again = useKey();
  if (!found)
    return (
      <>
        <Top title={error ? "This workstream cannot be shown" : "Opening"} />
        <div className="middle">
          <Problem text={error} />
        </div>
      </>
    );
  const { workstream: w, stages, items, runs, links } = found;
  const over = w.finishedAt !== undefined;
  const base = `/p/${project.id}/w/${id}`;
  const post = (path: string, body: unknown = {}) => call(`/workstreams/${id}/${path}`, body);
  const cut = runs.findLast((r) => r.state === "failed" && r.stage) ?? runs.findLast((r) => r.state === "failed");
  const startOver = () =>
    act(async () => go(`/p/${project.id}/w/${(await call<Workstream>(`/workstreams/${id}/again`, { key: again.key })).id}`));
  const facts = (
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
        <dd>{money(w.spentUsd)}</dd>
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
              {links.length > 0 && w.state === "done" && (
                <section className="card good" aria-label="Delivered">
                  <h2>Delivered</h2>
                  <div className="row wrap">
                    {links.map((l) => (
                      <a key={l} className="button" href={l} target="_blank" rel="noreferrer">
                        Pull request {l.split("/").at(-1)}
                      </a>
                    ))}
                  </div>
                </section>
              )}
              {w.asks.map((a) => (a.kind === "retry" ? (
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
                    <button type="button" className="button main" disabled={busy} onClick={() => void startOver()}>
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

const when = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString()
    ? clock(iso)
    : new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const runSays = (r: WorkRun) => (r.reason?.startsWith("interrupted") ? "interrupted" : r.state === "done" ? money(r.spentUsd) : { working: "working", waits: "waiting", interrupted: "interrupted", failed: "failed", stopped: "stopped" }[r.state]);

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

const LABELS: Record<string, string> = { approved: "Approve", changes: "Ask for changes", rejected: "Reject" };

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
  return (
    <section className="card asks" aria-label="Question">
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 300 }}>
          <div className={ask.prompt.length < 120 ? "ask-prompt" : ""}>
            <Text>{ask.prompt}</Text>
          </div>
          {ask.note && <Text>{ask.note}</Text>}
          {!first && ask.hint && <p className="soft small">{ask.hint}</p>}
        </div>
        {explaining === null && first && (
          <div className="row wrap" style={{ gap: 10 }}>
            {others.map((c) => (
              <button key={c} type="button" className="button" disabled={busy} onClick={() => setExplaining(c)}>
                {LABELS[c] ?? capital(c)}
              </button>
            ))}
            <button type="button" className="button main" disabled={busy} onClick={() => send({ choice: first })}>
              {LABELS[first] ?? capital(first)}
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
              {explaining ? (LABELS[explaining] ?? capital(explaining)) : "Send"}
            </button>
          </div>
        </form>
      )}
      <Problem text={error} />
    </section>
  );
}

export function RunScreen({ project, work, id }: { project: Project; work: string; id: string }) {
  const { found, error } = useWork<RunDetail>(work, `/workstreams/${work}/runs/${id}`);
  const back = (
    <Link to={`/p/${project.id}/w/${work}`} className="button">
      Back to the workstream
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
          <div className="bottom soft small">To steer this run, message the foreman in the workstream.</div>
        </div>
        <Side>{facts}</Side>
      </div>
    </>
  );
}
