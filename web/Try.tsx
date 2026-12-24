import { useState } from "react";
import type { AppState, Draft, DraftPage, NewTry, PretendPull, TryScore, Workstream, WorkstreamDetail } from "../shared/types.ts";
import { call, useSeen } from "./api.ts";
import { ago, Composer, Diff, Dot, Problem, Text, useAction, useNow } from "./parts.tsx";
import { go, Link } from "./router.tsx";
import { useWork, WorkFacts, WorkParts } from "./Work.tsx";

const SAYS: Record<Workstream["state"], string> = { working: "Working", asks: "Waits for you", interrupted: "Interrupted", done: "Finished", stopped: "Stopped", failed: "Did not work out" };

/** What was filled in last stays, so that the same request can be tried on the changed draft. */
const lastOf = (draft: string): NewTry & { limit: string } => ({
  request: "",
  project: null,
  secrets: [],
  limitUsd: 10,
  limit: "10",
  ...(JSON.parse(localStorage.getItem(`estate-manager-try-${draft}`) ?? "{}") as Partial<NewTry & { limit: string }>),
});

/** Does one task with a draft, before anyone relies on it. */
export function TryForm({ state, draft, page }: { state: AppState; draft: Draft; page: DraftPage }) {
  const [ask, setAsk] = useState(() => lastOf(draft.id));
  const { busy, error, act } = useAction();
  const now = useNow();
  const edit = (change: Partial<typeof ask>) => setAsk((a) => ({ ...a, ...change }));
  const tries = state.tries.filter((t) => t.draft === draft.id);
  const projects = state.projects.filter((p) => p.repo);
  const project = projects.some((p) => p.id === ask.project) ? ask.project : null;
  const secrets = ask.secrets.filter((s) => page.keys.some((k) => k.name === s));
  const limitUsd = Number(ask.limit.replace(/^\s*\$/, "") || NaN);
  const wrong = !page.faults || page.faults.some((f) => f.severity === "error");
  return (
    <>
      <form
        className="col"
        aria-label="Try it"
        style={{ gap: 22 }}
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            const { id } = await call<{ id: string }>(`/drafts/${draft.id}/tries`, { request: ask.request, project, secrets, limitUsd });
            localStorage.setItem(`estate-manager-try-${draft.id}`, JSON.stringify(ask));
            go(`/drafts/${draft.id}/try/${id}`);
          });
        }}
      >
        <div>
          <h2>Try it before you save it</h2>
          <p className="soft">The draft does one task as it is now. GitHub is only pretended: it works on a private copy, and you see the pull requests that it would have opened.</p>
        </div>
        <label className="field">
          What should it do?
          <textarea rows={4} value={ask.request} onChange={(e) => edit({ request: e.target.value })} />
        </label>
        <label className="field">
          Project
          <select className="button" style={{ maxWidth: "none", textAlign: "left" }} value={project ?? ""} onChange={(e) => edit({ project: e.target.value || null })}>
            <option value="">None, for a factory that starts from nothing</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {page.keys.length > 0 && (
          <fieldset className="col" style={{ gap: 10, border: 0, margin: 0, padding: 0 }}>
            <legend className="soft" style={{ padding: 0, fontSize: 14, marginBottom: 6 }}>
              Keys it may use in this try
            </legend>
            {page.keys.map((k) => (
              <label key={k.name} className="row">
                <input
                  type="checkbox"
                  checked={secrets.includes(k.name)}
                  onChange={(e) => edit({ secrets: e.target.checked ? [...secrets, k.name] : secrets.filter((s) => s !== k.name) })}
                />
                <span style={{ overflowWrap: "anywhere" }}>
                  <span className="mono">{k.name}</span>
                  {(k.login || !k.set) && (
                    <span className="soft small">{[k.login && "it signs in with this", !k.set && "not set in this app"].filter(Boolean).join(", ").replace(/^/, ", ")}</span>
                  )}
                </span>
              </label>
            ))}
            <p className="soft small">A ticked key is used for real. Your GitHub token is never given.</p>
          </fieldset>
        )}
        <label className="field" style={{ width: 170 }}>
          Stop and ask at, in $
          <input inputMode="decimal" value={ask.limit} onChange={(e) => edit({ limit: e.target.value })} />
        </label>
        {error && (
          <pre className="error refused" role="alert">
            {error}
          </pre>
        )}
        <div>
          <button type="submit" className="button main" disabled={busy || wrong || !ask.request.trim() || !(limitUsd > 0)}>
            {busy ? "Starting" : tries.length ? "Try again" : "Try it"}
          </button>
        </div>
      </form>
      {tries.length > 0 && (
        <section aria-label="Earlier tries">
          <h2>Earlier tries</h2>
          {tries.map((t) => (
            <Link key={t.id} to={`/drafts/${draft.id}/try/${t.id}`} className="line">
              <Dot state={t.state} />
              <span className="grow">
                <span style={{ display: "block", overflowWrap: "anywhere" }}>{t.title}</span>
                <span className="soft small">{SAYS[t.state]}</span>
              </span>
              <span className="soft small">{ago(t.createdAt, now)}</span>
            </Link>
          ))}
        </section>
      )}
    </>
  );
}

/** One try: how it went, what it made, and what it would have done on GitHub. */
export function TryScreen({ draft, id, isScored }: { draft: Draft; id: string; isScored: boolean }) {
  const { found, error } = useWork<WorkstreamDetail>(id, `/workstreams/${id}`);
  const { busy, error: failed, act } = useAction();
  useSeen(id, found?.workstream.updatedAt);
  const form = `/drafts/${draft.id}/try`;
  if (!found) return <Problem text={error} />;
  const { workstream: w, tried } = found;
  const over = w.finishedAt !== undefined;
  const stop = () => void act(() => call(`/workstreams/${id}/stop`, {}));
  return (
    <>
      <div>
        <Link to={form} className="small">
          All tries
        </Link>
        <h2 style={{ fontSize: 22, marginTop: 8, overflowWrap: "anywhere" }}>{w.title}</h2>
        <p className="row soft small" style={{ gap: 8 }} role="status">
          <Dot state={w.state} /> {SAYS[w.state]}
        </p>
      </div>
      {error && <div className="banner">{error} This is how it was last seen.</div>}
      <div className="feed" style={{ padding: 0, margin: 0 }}>
        <WorkParts found={found} base={`/w/${id}`} again={() => go(form)} />
      </div>
      {tried && tried.pulls.length > 0 && <Pretended pulls={tried.pulls} />}
      {tried && tried.scores.length > 0 && <Scores scores={tried.scores} />}
      {isScored && w.state === "done" && !over && <p className="soft">It is scored once you end it.</p>}
      {w.state === "done" && !over && (
        <Composer label="Message the foreman" draft={`work-${id}`} send={(text) => call(`/workstreams/${id}/messages`, { text })} />
      )}
      <Problem text={failed} />
      <div className="row wrap">
        {!over && (
          <button type="button" className="button" disabled={busy} onClick={stop}>
            {w.state === "done" ? "End it" : "Stop"}
          </button>
        )}
        <Link to={form} className="button main">
          Try again
        </Link>
      </div>
      <WorkFacts found={found} base={`/w/${id}`} />
    </>
  );
}

function Pretended({ pulls }: { pulls: PretendPull[] }) {
  return (
    <section className="col" aria-label="What it would have done on GitHub">
      <h2>What it would have done on GitHub</h2>
      {pulls.map((p) => (
        <details key={`${p.repo} ${p.number}`} className="card">
          <summary>
            <strong>{p.title}</strong>
            <span className="soft small" style={{ display: "block", overflowWrap: "anywhere" }}>
              {{ open: "Open a pull request", merged: "Open and merge a pull request", closed: "Open and close a pull request" }[p.state]} in {p.repo}, from {p.branch} to {p.base}
            </span>
          </summary>
          <div className="col" style={{ marginTop: 14 }}>
            {p.body && <Text>{p.body}</Text>}
            <Diff files={p.diff} />
          </div>
        </details>
      ))}
    </section>
  );
}

const Scores = ({ scores }: { scores: TryScore[] }) => (
  <section aria-label="How it was scored">
    <h2>How it was scored</h2>
    {scores.map((s, i) => (
      <div key={i} className="line">
        <Dot state={s.state === "working" ? "working" : s.state === "failed" || s.passed === undefined ? "stopped" : s.passed ? "done" : "failed"} />
        <div className="grow">
          <strong style={{ fontWeight: 600 }}>
            {s.scorer}: {{ working: "is judging", failed: "could not judge", done: s.label }[s.state]}
          </strong>
          {s.why && <div className="soft small">{s.why}</div>}
        </div>
      </div>
    ))}
  </section>
);
