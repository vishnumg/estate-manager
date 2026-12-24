import { useEffect, useState } from "react";
import { dollars } from "../shared/news.ts";
import type { AppState, FactorySpending, Limits, Workstream } from "../shared/types.ts";
import { call } from "./api.ts";
import { money, Problem, useAction, useNow } from "./parts.tsx";
import { Link } from "./router.tsx";
import { Tabs } from "./Settings.tsx";

const DAYS = 14;
const dayOf = (at: Date) => at.toDateString();

/** What the work that started on each of the last days has cost. */
function daily(work: Workstream[], now: number): { day: string; usd: number }[] {
  const spent = new Map<string, number>();
  for (const w of work) {
    const day = dayOf(new Date(w.createdAt));
    spent.set(day, (spent.get(day) ?? 0) + w.spentUsd);
  }
  return Array.from({ length: DAYS }, (_, i) => {
    const at = new Date(now);
    at.setDate(at.getDate() - (DAYS - 1 - i));
    return { day: at.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }), usd: spent.get(dayOf(at)) ?? 0 };
  });
}

function Days({ work }: { work: Workstream[] }) {
  const days = daily(work, useNow());
  const [at, setAt] = useState<number | null>(null);
  const most = days.reduce((a, b) => (b.usd > a.usd ? b : a));
  if (most.usd === 0) return <p className="soft small grow">Nothing was spent in the last {DAYS} days.</p>;
  const said = at === null ? most : (days[at] ?? most);
  return (
    <>
      <div className="bars" role="group" aria-label={`Spending on each of the last ${DAYS} days`} onPointerLeave={() => setAt(null)}>
        {days.map((d, i) => (
          <button
            key={d.day}
            type="button"
            aria-label={`${d.day}: ${money(d.usd)}`}
            onPointerEnter={() => setAt(i)}
            onFocus={() => setAt(i)}
            onBlur={() => setAt(null)}
          >
            <span style={{ height: d.usd ? Math.max(3, (d.usd / most.usd) * 120) : 0, ...(d === said && { background: "var(--accent)" }) }} />
          </button>
        ))}
      </div>
      <p className="soft small" style={{ width: 190 }} aria-hidden="true">
        {at === null ? `Last ${DAYS} days, by the day work started. The most was on` : ""} {said.day}: {money(said.usd)}
      </p>
    </>
  );
}

const shown = (usd: number | null) => (usd === null ? "None" : dollars(usd));
/** What was typed as a limit. Empty is none. */
function typed(text: string): number | null | undefined {
  const plain = text.trim().replace(/^\$/, "");
  if (!plain) return null;
  const usd = Number(plain);
  return usd > 0 ? usd : undefined;
}

function Change({ factory, done, cancel }: { factory: FactorySpending; done: () => Promise<void>; cancel: () => void }) {
  const [one, setOne] = useState(String(factory.taskLimitUsd ?? ""));
  const [month, setMonth] = useState(String(factory.monthLimitUsd ?? ""));
  const { busy, error, act } = useAction();
  const [taskLimitUsd, monthLimitUsd] = [typed(one), typed(month)];
  return (
    <form
      className="card"
      aria-label={`Limits of ${factory.factory}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (taskLimitUsd === undefined || monthLimitUsd === undefined) return;
        const limits: Limits = { taskLimitUsd, monthLimitUsd };
        void act(async () => {
          await call(`/factories/${encodeURIComponent(factory.factory)}/limits`, limits, "PUT");
          await done();
        });
      }}
    >
      <h2>Limits of {factory.factory}, in $</h2>
      <div className="two">
        <label className="field">
          One workstream
          <input inputMode="decimal" placeholder="None" value={one} onChange={(e) => setOne(e.target.value)} autoFocus />
        </label>
        <label className="field">
          Each month
          <input inputMode="decimal" placeholder="None" value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
      </div>
      <Problem text={error} />
      <div className="row wrap">
        <span className="soft small grow">Work that has started keeps its own limit. Leave a field empty for no limit.</span>
        <button type="button" className="button" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="button main" disabled={busy || taskLimitUsd === undefined || monthLimitUsd === undefined}>
          Save
        </button>
      </div>
    </form>
  );
}

export function Spending({ state }: { state: AppState }) {
  const [factories, setFactories] = useState<FactorySpending[] | null>(null);
  const [error, setError] = useState("");
  const [changing, setChanging] = useState<string | null>(null);
  const read = async () => {
    try {
      setFactories(await call<FactorySpending[]>("/spending"));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const spent = state.workstreams.reduce((sum, w) => sum + w.spentUsd, 0);
  useEffect(() => void read(), [state.ofr, state.factories.length, spent]);
  const now = new Date(useNow());
  const thisMonth = (w: Workstream) => {
    const at = new Date(w.createdAt);
    return at.getMonth() === now.getMonth() && at.getFullYear() === now.getFullYear();
  };
  const edited = factories?.find((f) => f.factory === changing);
  return (
    <>
      <Tabs at="spending" />
      {state.ofr === "down" && (
        <div className="banner">
          The factory runtime is not running, and it keeps the limits. <Link to="/setup">Check this computer</Link>
        </div>
      )}
      <div className="scroll">
        <div className="page broad" style={{ gap: 34 }}>
          {state.ofr === "up" && <Problem text={error} />}
          {factories?.length === 0 && <p className="soft">What your factories spend shows here. There are none yet.</p>}
          {!!factories?.length && (
            <>
              <section className="row wrap" style={{ gap: 28 }} aria-label="This month">
                <div style={{ width: 220 }}>
                  <div className="soft small">This month</div>
                  <div className="figure">{money(factories.reduce((sum, f) => sum + f.monthSpentUsd, 0))}</div>
                  <div className="soft small">in {factories.length === 1 ? "one factory" : `${factories.length} factories`}</div>
                </div>
                <Days work={state.workstreams} />
              </section>
              <section className="col" style={{ gap: 12 }} aria-label="Limits">
                <h2>Limits</h2>
                <p className="soft small">At a limit, work pauses and asks you in the Inbox. Costs are known when Claude ends a turn, so work can go a little past its limit.</p>
                {edited && (
                  <Change
                    key={edited.factory}
                    factory={edited}
                    cancel={() => setChanging(null)}
                    done={async () => {
                      await read();
                      setChanging(null);
                    }}
                  />
                )}
                <div style={{ overflowX: "auto" }}>
                  <table className="runs">
                    <thead>
                      <tr>
                        {["Factory", "Workstreams this month", "Spent this month", "Limit each month", "Limit for one workstream", ""].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {factories.map((f) => (
                        <tr key={f.factory}>
                          <td style={{ color: "var(--text)", fontSize: 14 }}>{f.factory}</td>
                          <td>{state.workstreams.filter((w) => w.factory === f.factory && thisMonth(w)).length}</td>
                          <td style={f.monthLimitUsd !== null && f.monthSpentUsd >= f.monthLimitUsd ? { color: "var(--orange)" } : {}}>{money(f.monthSpentUsd)}</td>
                          <td>{shown(f.monthLimitUsd)}</td>
                          <td>{shown(f.taskLimitUsd)}</td>
                          <td style={{ paddingRight: 0, textAlign: "right" }}>
                            <button type="button" className="link" aria-label={`Change the limits of ${f.factory}`} onClick={() => setChanging(f.factory)}>
                              Change
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
              <p className="soft small">
                Amounts are what Claude Code reports at API prices. With a Claude subscription they show use, not a bill. Threads are not counted, and neither are agents that report no cost, such as Codex and Gemini.
              </p>
            </>
          )}
        </div>
      </div>
    </>
  );
}
