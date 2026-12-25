import { useEffect, useState } from "react";
import type { AppState, Container, RuntimeDefaults, RuntimeView } from "../shared/types.ts";
import { call } from "./api.ts";
import { bytes, Dot, Problem, useAction, useRead } from "./parts.tsx";
import { Link } from "./router.tsx";
import { Tabs } from "./Settings.tsx";

/** Open Factory Runtime on this computer: whether it runs, what it holds, and how it works by default. */
export function RuntimePage({ state }: { state: AppState }) {
  const { found, error, read } = useRead<RuntimeView>("/runtime", [state.ofr, state.workstreams]);
  // A container goes a while after its work has ended, and nothing says so.
  const holds = !!found?.containers?.length;
  useEffect(() => {
    if (!holds) return;
    const timer = setInterval(() => void read(), 3_000);
    return () => clearInterval(timer);
  }, [holds]);
  return (
    <>
      <Tabs at="runtime" />
      <div className="scroll">
        <div className="page" style={{ gap: 32 }}>
          <Problem text={error} />
          {found && (
            <>
              <Status state={state} view={found} read={read} />
              {found.containers && <Containers state={state} containers={found.containers} read={read} />}
              <Problem text={found.problem ?? ""} />
              {found.defaults && <Defaults saved={found.defaults} read={read} />}
            </>
          )}
        </div>
      </div>
    </>
  );
}

type Read = { read: () => Promise<void> };

function Status({ state, view, read }: { state: AppState; view: RuntimeView } & Read) {
  const { busy, error, act } = useAction();
  const [log, setLog] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const working = state.workstreams.filter((w) => w.state === "working").length;
  const showLog = () => act(async () => setLog((await call<{ text: string }>("/runtime/log")).text));
  const restart = () =>
    act(async () => {
      setAsking(false);
      try {
        await call("/runtime/restart", {});
      } finally {
        await read();
      }
    });
  return (
    <section className="card" aria-label="Status">
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 260 }}>
          <strong className="row" style={{ gap: 10 }}>
            <Dot state={view.version ? "done" : "failed"} />
            {view.version ? `Running, version ${view.version}` : "Not running"}
          </strong>
          <p className="soft small">
            {view.spec && `Open Factory Spec ${view.spec}. `}
            {view.isService ? (view.startsItself ? "Starts with the computer." : "Does not start with the computer.") : "It is not a service here, so it can only be restarted where it was started."}
          </p>
        </div>
        {view.isService && (
          <>
            <button type="button" className="button" disabled={busy} onClick={() => (log === null ? void showLog() : setLog(null))}>
              {log === null ? "Show log" : "Hide log"}
            </button>
            <button type="button" className="button" disabled={busy || asking} onClick={() => (working && view.version ? setAsking(true) : void restart())}>
              {busy ? "One moment" : view.version ? "Restart" : "Start"}
            </button>
          </>
        )}
        {!view.version && !view.isService && <Link to="/setup">Check this computer</Link>}
      </div>
      {asking && (
        <div className="row wrap" role="group" aria-label="Restart now?">
          <span className="grow small">
            {working === 1 ? "One workstream is" : `${working} workstreams are`} working. A restart cuts that off, and each then asks whether to try again. Waiting ones carry on.
          </span>
          <button type="button" className="button" onClick={() => setAsking(false)}>
            Cancel
          </button>
          <button type="button" className="button main" onClick={() => void restart()}>
            Restart now
          </button>
        </div>
      )}
      <Problem text={error} />
      {log !== null && (
        <pre className="log" aria-label="Log" tabIndex={0} ref={(e) => void e?.scrollTo(0, e.scrollHeight)}>
          {log.trim() || "The log is empty."}
        </pre>
      )}
    </section>
  );
}

function Containers({ state, containers, read }: { state: AppState; containers: Container[] } & Read) {
  const { busy, error, act } = useAction();
  const total = containers.reduce((sum, c) => sum + (c.bytes ?? 0), 0);
  return (
    <section className="col" style={{ gap: 12 }} aria-label="Containers">
      <h2>Containers</h2>
      {containers.length === 0 ? (
        <p className="soft small">None now. A workstream has one for each worker, and they go away when it ends.</p>
      ) : (
        <div>
          {containers.map((c) => {
            const work = state.workstreams.find((w) => w.id === c.work);
            return (
              <div key={c.work} className="line" role="group" aria-label={work?.title ?? "Other work"}>
                <Dot state={work?.state ?? "stopped"} />
                <span className="grow" style={{ minWidth: 0 }}>
                  <span style={{ display: "block", overflowWrap: "anywhere" }}>{work ? <Link to={`/w/${work.id}`}>{work.title}</Link> : "Other work"}</span>
                  <span className="soft small">
                    {[work?.about, c.isAwake ? "awake" : "asleep", c.count > 1 && `${c.count} containers`, c.bytes !== undefined && bytes(c.bytes)].filter(Boolean).join(", ")}
                  </span>
                </span>
                {work && !work.finishedAt && (
                  <button type="button" className="button" disabled={busy} onClick={() => void act(async () => (await call(`/workstreams/${work.id}/stop`, {}), await read()))}>
                    Stop it
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {containers.length > 1 && total > 0 && <p className="soft small">{bytes(total)} together.</p>}
      <Problem text={error} />
    </section>
  );
}

const FIELDS: [keyof RuntimeDefaults, string, string, number, string?][] = [
  ["runsAtOnce", "Runs that work at the same time", "runs", 0, "Others wait for a free place. 0 sets no limit."],
  ["vcpus", "Processors for each run", "processors", 1],
  ["memoryGb", "Memory for each run", "GB", 1],
  ["freeDiskGb", "Keep this much disk free", "GB", 0, "Below it, no new container starts. 0 turns this off."],
  ["silenceHours", "Give up on a stage that has gone silent for", "hours", 0, "Then it asks you whether to try again. 0 waits forever."],
  ["sleepMinutes", "Put waiting containers to sleep after", "minutes", 1, "Your next message wakes them."],
  ["endDays", "End quiet workstreams after", "days", 1],
];

function Defaults({ saved, read }: { saved: RuntimeDefaults } & Read) {
  const [typed, setTyped] = useState<Partial<Record<keyof RuntimeDefaults, string>>>({});
  const [isNew, setNew] = useState(false);
  const { busy, error, act } = useAction();
  const value = (key: keyof RuntimeDefaults) => typed[key] ?? String(saved[key]);
  const fits = FIELDS.every(([key, , , least]) => /^\d{1,5}$/.test(value(key)) && Number(value(key)) >= least);
  const differs = FIELDS.some(([key]) => value(key) !== String(saved[key]));
  const save = () =>
    act(async () => {
      await call("/runtime/defaults", Object.fromEntries(FIELDS.map(([key]) => [key, Number(value(key))])), "PUT");
      await read();
      setTyped({});
      setNew(true);
    });
  return (
    <form
      className="col"
      style={{ gap: 12 }}
      aria-label="Defaults"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h2>Defaults</h2>
      <div>
        {FIELDS.map(([key, says, unit, , more]) => (
          <label key={key} className="line">
            <span className="grow">
              {says}
              {more && (
                <span className="soft small" style={{ display: "block" }}>
                  {more}
                </span>
              )}
            </span>
            <input className="amount" inputMode="numeric" value={value(key)} onChange={(e) => setTyped((t) => ({ ...t, [key]: e.target.value.trim() }))} />
            <span className="soft small" style={{ width: 70 }}>
              {unit}
            </span>
          </label>
        ))}
      </div>
      <Problem text={error} />
      <div className="row wrap">
        <span className="soft small grow" role="status">
          {isNew && !differs ? "Saved. Restart the runtime to use them." : "A factory can ask for its own processors and memory."}
        </span>
        <button type="submit" className="button main" disabled={busy || !fits || !differs}>
          Save
        </button>
      </div>
    </form>
  );
}
