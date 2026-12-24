import { useState } from "react";
import { linkTo } from "../shared/news.ts";
import type { AppState, Workstream, WorkState } from "../shared/types.ts";
import { ago, Dot, money, Top, useNow } from "./parts.tsx";
import { Link } from "./router.tsx";
import { workNow } from "./Sidebar.tsx";

const DAY = 24 * 3600_000;
const PERIODS: Record<string, [string, number]> = {
  day: ["Last 24 hours", DAY],
  week: ["Last 7 days", 7 * DAY],
  month: ["Last 30 days", 30 * DAY],
  all: ["Any time", Infinity],
};
const STATES: Record<string, [string, WorkState[]]> = {
  working: ["Working", ["working"]],
  asks: ["Needs you", ["asks", "interrupted"]],
  done: ["Delivered", ["done"]],
  ended: ["Failed or stopped", ["failed", "stopped"]],
};
type Picked = { project: string; factory: string; state: string; period: string };
const KEPT = "runs";
const none: Picked = { project: "", factory: "", state: "", period: "week" };

function Pick(props: { label: string; value: string; options: [string, string][]; change: (v: string) => void }) {
  return (
    <select className="button" aria-label={props.label} value={props.value} onChange={(e) => props.change(e.target.value)}>
      {props.options.map(([value, name]) => (
        <option key={value} value={value}>
          {name}
        </option>
      ))}
    </select>
  );
}

export function Runs({ state }: { state: AppState }) {
  const now = useNow();
  const [picked, setPicked] = useState<Picked>(() => ({ ...none, ...JSON.parse(sessionStorage.getItem(KEPT) ?? "{}") }));
  const pick = (part: Partial<Picked>) => {
    const next = { ...picked, ...part };
    sessionStorage.setItem(KEPT, JSON.stringify(next));
    setPicked(next);
  };
  const [period, length] = PERIODS[picked.period] ?? ["", Infinity];
  const inTime = state.workstreams.filter((w) => now - Date.parse(w.createdAt) < length);
  const fits = (w: Workstream) =>
    (!picked.project || (w.project ?? "none") === picked.project) &&
    (!picked.factory || w.factory === picked.factory) &&
    (!picked.state || STATES[picked.state]?.[1].includes(w.state));
  const shown = inTime.filter(fits).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const factories = [...new Set([...state.factories.map((f) => f.name), ...state.workstreams.map((w) => w.factory)])].sort();
  const spent = shown.reduce((sum, w) => sum + w.spentUsd, 0);
  const nameOf = (w: Workstream) => state.projects.find((p) => p.id === w.project)?.name ?? "No project";
  return (
    <>
      <Top title="Runs" sub={`${money(spent)}, ${period.toLowerCase()}`} />
      <div className="scroll">
        <div className="page broad">
          <div className="row wrap" style={{ gap: 10 }}>
            <Pick
              label="Project"
              value={picked.project}
              options={[["", "All projects"], ...state.projects.map((p): [string, string] => [p.id, p.name]), ["none", "No project"]]}
              change={(project) => pick({ project })}
            />
            <Pick label="Factory" value={picked.factory} options={[["", "All factories"], ...factories.map((f): [string, string] => [f, f])]} change={(factory) => pick({ factory })} />
            <Pick
              label="State"
              value={picked.state}
              options={[["", "Any state"], ...Object.entries(STATES).map(([k, [name]]): [string, string] => [k, name])]}
              change={(s) => pick({ state: s })}
            />
            <span className="grow" />
            <Pick label="Started" value={picked.period} options={Object.entries(PERIODS).map(([k, [name]]) => [k, name])} change={(p) => pick({ period: p })} />
          </div>
          {state.ofr === "down" && <p className="soft">The factory runtime is not running. This is how its work was last seen.</p>}
          {shown.length === 0 ? (
            <p className="soft">{state.workstreams.length === 0 ? "No factory has run yet." : "No run fits these choices."}</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="runs">
                <thead>
                  <tr>
                    {["Run", "Project", "Factory", "Started by", "State", "Spent", "Started"].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((w) => (
                    <tr key={w.id}>
                      <td>
                        <Link to={linkTo(w)}>{w.title}</Link>
                      </td>
                      <td>{nameOf(w)}</td>
                      <td>{w.factory}</td>
                      <td title={w.startedBy}>{w.source}</td>
                      <td>
                        <span className="row" style={{ gap: 8 }}>
                          <Dot state={w.state} />
                          {w.state === "done" ? "delivered" : workNow(w)}
                        </span>
                      </td>
                      <td>{money(w.spentUsd)}</td>
                      <td>{ago(w.createdAt, now)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {state.workstreams.length >= 200 && <p className="soft small">Only the newest 200 runs are listed.</p>}
        </div>
      </div>
    </>
  );
}
