import { useEffect, useState } from "react";
import type { AppState, Missed, SpendingLimit, Thread, Workstream } from "../shared/types.ts";
import { AlertsSwitch } from "./alerts.tsx";
import { call } from "./api.ts";
import { ago, dollars, Dot, Problem, Top, useAction, useNow } from "./parts.tsx";
import { Link } from "./router.tsx";
import { answerSays, isWork, linkTo, needsYou } from "./Sidebar.tsx";

/** As much again as the limit was, and above what is spent already. */
export const raised = ({ limitUsd, spentUsd }: SpendingLimit) => Math.ceil(Math.max(limitUsd * 2, spentUsd * 1.5));

/** What a thing asks, as one line. */
export function asks(item: Thread | Workstream): string {
  if (!isWork(item)) return item.ask?.kind === "command" ? `${item.waits}?` : (item.waits ?? item.title);
  const ask = item.asks[0];
  if (ask?.limit) return `${ask.limit.on === "month" ? `${item.factory} has` : `${item.title} has`} reached its ${dollars(ask.limit.limitUsd)} limit${ask.limit.on === "month" ? " for this month" : ""}`;
  return !ask || ask.kind === "retry" ? `${item.title} was interrupted` : ask.prompt;
}

/** The answer that can be given without opening it, if there is one. */
function quick(item: Thread | Workstream): { says: string; path: string; body: unknown } | undefined {
  if (!isWork(item))
    return item.ask?.kind === "command"
      ? { says: "Allow", path: `/threads/${item.id}/asks/${encodeURIComponent(item.ask.id)}`, body: { allow: true } }
      : undefined;
  const ask = item.asks[0];
  const choice = ask?.choices[0];
  if (!ask || !choice || item.asks.length > 1) return undefined;
  if (ask.limit) {
    const limitUsd = raised(ask.limit);
    return { says: `Raise to ${dollars(limitUsd)}`, path: `/workstreams/${item.id}/asks/${encodeURIComponent(ask.id)}`, body: { choice, limitUsd } };
  }
  return { says: answerSays(choice), path: `/workstreams/${item.id}/asks/${encodeURIComponent(ask.id)}`, body: { choice } };
}

function Waiting({ item, state, now }: { item: Thread | Workstream; state: AppState; now: number }) {
  const { busy, error, act } = useAction();
  const project = state.projects.find((p) => p.id === item.project)?.name;
  const answer = quick(item);
  const from = isWork(item) ? [project, item.factory, item.state === "asks" && item.title] : item.draft ? [`factory ${state.drafts.find((d) => d.id === item.draft)?.name ?? "draft"}`] : [project, `thread ${item.title}`];
  return (
    <section className="card waiting" aria-label={item.title}>
      <div className="row wrap">
        <Dot state={item.state} />
        <div className="grow" style={{ flexBasis: 220 }}>
          <div className="says">{asks(item)}</div>
          <div className="soft small">
            {from.filter(Boolean).join(", ")}, {ago(item.updatedAt, now)}
          </div>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <Link to={linkTo(item)} className={answer ? "button" : "button main"}>
            {isWork(item) && item.state === "asks" ? "Read" : "Open"}
          </Link>
          {answer && (
            <button type="button" className="button main" disabled={busy} onClick={() => void act(() => call(answer.path, answer.body))}>
              {answer.says}
            </button>
          )}
        </div>
      </div>
      <Problem text={error} />
    </section>
  );
}

const day = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });

/** Something that did not start, because the computer was off. */
export function MissedStart({ missed: m }: { missed: Missed }) {
  const { busy, error, act } = useAction();
  const answer = (action: string) => void act(() => call(`/missed/${encodeURIComponent(m.id)}`, { action }));
  return (
    <section className="card waiting" aria-label={`Missed: ${m.title}`}>
      <div className="row wrap">
        <Dot state="asks" />
        <div className="grow" style={{ flexBasis: 220 }}>
          <div className="says">{m.count === 1 ? `${m.title} did not start` : `${m.title} did not start ${m.count} times`}</div>
          <div className="soft small">
            <Link to={`/factories/${encodeURIComponent(m.factory)}/starts`}>{m.factory}</Link>, the computer was off on {day(m.dueAt)}
          </div>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <button type="button" className="button" disabled={busy} onClick={() => answer("skip")}>
            Skip
          </button>
          <button type="button" className="button main" disabled={busy} onClick={() => answer("run")}>
            {m.count === 1 ? "Run it now" : "Run once now"}
          </button>
        </div>
      </div>
      <Problem text={error} />
    </section>
  );
}

const WEEKS = 14 * 24 * 3600_000;

export function Inbox({ state }: { state: AppState }) {
  const now = useNow();
  // What was new on arrival stays on the page until one leaves it.
  const [seen] = useState(state.seen);
  useEffect(() => () => void call("/seen", {}).catch(() => {}), []);
  const waiting = needsYou(state).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const since = [...state.workstreams, ...state.threads]
    .filter((x) => x.state === "done" || x.state === "failed" || (x.state === "interrupted" && isWork(x) && x.finishedAt))
    .filter((x) => x.updatedAt > (seen.all ?? "") && x.updatedAt > (seen[x.id] ?? "") && now - Date.parse(x.updatedAt) < WEEKS)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <>
      <Top title="Inbox" sub="All projects">
        <AlertsSwitch />
      </Top>
      <div className="scroll">
        <div className="page">
          {state.ofr === "down" && state.factories.length > 0 && (
            <p className="soft">The factory runtime is not running, so workstreams are shown as they were last seen.</p>
          )}
          <section className="col" style={{ gap: 12 }} aria-label="Needs you">
            <h2>Needs you</h2>
            {waiting.length + state.missed.length === 0 && <p className="soft">Nothing waits for you.</p>}
            {waiting.map((x) => (
              <Waiting key={x.id} item={x} state={state} now={now} />
            ))}
            {state.missed.map((m) => (
              <MissedStart key={m.id} missed={m} />
            ))}
          </section>
          {since.length > 0 && (
            <section aria-label="Since you last looked">
              <h2>Since you last looked</h2>
              {since.map((x) => (
                <Link key={x.id} to={linkTo(x)} className="line">
                  <Dot state={x.state} />
                  <span className="grow">
                    <span style={{ display: "block" }}>{x.title}</span>
                    <span className="soft small">
                      {isWork(x)
                        ? `${x.factory} ${{ done: "has delivered", failed: "did not work out" }[x.state as string] ?? "was interrupted"}`
                        : x.state === "done"
                          ? "Claude Code answered"
                          : "Claude Code did not finish"}
                    </span>
                  </span>
                  <span className="soft small">{ago(x.updatedAt, now)}</span>
                </Link>
              ))}
            </section>
          )}
        </div>
      </div>
    </>
  );
}
