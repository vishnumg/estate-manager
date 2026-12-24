import type { AlertKinds, AppState, SpendingLimit, Thread, Workstream } from "./types.ts";

export const isWork = (x: Thread | Workstream): x is Workstream => "factory" in x;

/** Work that belongs to no project has an address of its own. */
export function linkTo(x: Thread | Workstream): string {
  if (x.draft) return `/drafts/${x.draft}${isWork(x) ? `/try/${x.id}` : ""}`;
  const project = x.project ? `/p/${x.project}` : "";
  return `${project}/${isWork(x) ? "w" : "t"}/${x.id}`;
}

/** Everything that waits for a person. */
export function needsYou(state: Pick<AppState, "threads" | "workstreams" | "tries">, project?: string): (Thread | Workstream)[] {
  return [
    ...[...state.workstreams, ...state.tries].filter((w) => w.state === "asks" || (w.state === "interrupted" && !w.finishedAt)),
    ...state.threads.filter((t) => t.state === "asks"),
  ].filter((x) => !project || x.project === project);
}

/** A limit, without cents that are not there. */
export const dollars = (usd: number) => `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`;

function limitSays(item: Workstream, limit: SpendingLimit): string {
  const month = limit.on === "month";
  return `${month ? item.factory : item.title} has reached its ${dollars(limit.limitUsd)} limit${month ? " for this month" : ""}`;
}

/** What a thing asks, as one line. */
export function asks(item: Thread | Workstream): string {
  if (!isWork(item)) return item.ask?.kind === "command" ? `${item.waits}?` : (item.waits ?? item.title);
  const ask = item.asks[0];
  if (ask?.limit) return limitSays(item, ask.limit);
  return !ask || ask.kind === "retry" ? `${item.title} was interrupted` : ask.prompt;
}

export type News = {
  title: string;
  body: string;
  to: string;
  kind: keyof AlertKinds;
  /** The thread or workstream, and when it last changed. */
  of: string;
  at: string;
};

/** What is worth an alert now, by an id that stays the same until something new happens. */
export function news(state: Pick<AppState, "threads" | "workstreams" | "tries" | "alerts">): Map<string, News> {
  const all = new Map<string, News>();
  const add = (id: string, x: Thread | Workstream, kind: News["kind"], title: string, body: string) => {
    if (state.alerts[kind]) all.set(id, { title, body, to: linkTo(x), kind, of: x.id, at: x.updatedAt });
  };
  for (const x of needsYou(state)) add(`${x.id} ${(isWork(x) ? x.asks[0]?.id : x.ask?.id) ?? ""}`, x, "asks", asks(x), x.title);
  for (const w of [...state.workstreams, ...state.tries]) {
    if (w.state === "done") add(`${w.id} done ${w.updatedAt}`, w, "delivered", `${w.title} is ready`, w.factory);
    if (w.state === "failed") add(`${w.id} failed ${w.updatedAt}`, w, "problem", `${w.title} did not work out`, w.factory);
  }
  for (const t of state.threads) {
    if (t.state === "done") add(`${t.id} turn ${t.updatedAt}`, t, "turn", t.title, "Claude Code answered");
    if (t.state === "failed") add(`${t.id} turn ${t.updatedAt}`, t, "turn", t.title, "Claude Code did not finish");
  }
  return all;
}
