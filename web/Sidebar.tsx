import { useEffect, useRef, useState } from "react";
import type { AppState, Project, Thread, Workstream } from "../shared/types.ts";
import { Dot } from "./parts.tsx";
import { Link } from "./router.tsx";

export const threadSays = (t: Thread) =>
  ({ working: "working", asks: "needs you", done: "done", stopped: "stopped", failed: "did not finish" })[t.state];

export function workSays(w: Workstream): string {
  const now = {
    working: w.about || "starting",
    asks: w.asks.some((a) => a.kind === "limit") ? "at its limit" : w.asks.some((a) => a.kind === "gate") ? "needs approval" : "needs you",
    interrupted: "interrupted",
    done: "done",
    failed: "failed",
    stopped: "stopped",
  }[w.state];
  return `${w.factory}, ${now}`;
}

/** Everything that waits for a person. */
export function needsYou(state: AppState, project?: string): (Thread | Workstream)[] {
  return [
    ...state.workstreams.filter((w) => w.project && (w.state === "asks" || (w.state === "interrupted" && !w.finishedAt))),
    ...state.threads.filter((t) => t.state === "asks"),
  ].filter((x) => !project || x.project === project);
}

/** Workstreams that ended long ago leave the sidebar. The project's page still lists them. */
const recent = (w: Workstream) => !w.finishedAt || Date.now() - new Date(w.finishedAt).getTime() < 3 * 24 * 3600_000;

export function Sidebar({ state, project, path, open }: { state: AppState; project?: Project; path: string; open: boolean }) {
  const base = project ? `/p/${project.id}` : "";
  const here = (to: string) => (path === to || path.startsWith(`${to}/`) ? { "aria-current": "page" as const } : {});
  const threads = state.threads.filter((t) => t.project === project?.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const work = state.workstreams.filter((w) => w.project === project?.id && recent(w));
  return (
    <nav className={`sidebar${open ? " open" : ""}`} aria-label="Main">
      <Link to={base || "/"} className="brand">
        Estate Manager
      </Link>
      <Switcher state={state} project={project} />
      {project && (
        <>
          <div className="items">
            <div className="section">
              Threads
              <Link to={`${base}/new-thread`} aria-label="New thread">
                +
              </Link>
            </div>
            {threads.length === 0 && <span className="item soft small">None yet</span>}
            {threads.map((t) => (
              <Link key={t.id} to={`${base}/t/${t.id}`} className="item" {...here(`${base}/t/${t.id}`)}>
                <span className="name">{t.title}</span>
                <span className="sub">
                  <Dot state={t.state} />
                  <span>{threadSays(t)}</span>
                </span>
              </Link>
            ))}
          </div>
          <div className="items">
            <div className="section">
              Workstreams
              <Link to={`${base}/new-workstream`} aria-label="New workstream">
                +
              </Link>
            </div>
            {work.length === 0 && <span className="item soft small">{state.ofr === "down" ? "Factory runtime is off" : "None yet"}</span>}
            {work.map((w) => (
              <Link key={w.id} to={`${base}/w/${w.id}`} className="item" {...here(`${base}/w/${w.id}`)}>
                <span className="name">{w.title}</span>
                <span className="sub">
                  <Dot state={w.state} />
                  <span>{workSays(w)}</span>
                </span>
              </Link>
            ))}
          </div>
        </>
      )}
      <span className="grow" />
      <div className="items">
        <Link to="/factories" className="item" {...here("/factories")}>
          Factories
        </Link>
      </div>
    </nav>
  );
}

function Switcher({ state, project }: { state: AppState; project?: Project }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    addEventListener("pointerdown", outside);
    return () => removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div
      className="switcher"
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        box.current?.querySelector("button")?.focus();
      }}
    >
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="grow">{project?.name ?? "No project yet"}</span>
        <svg width="12" height="8" viewBox="0 0 12 8" fill="none" stroke="#a3a3a3" strokeWidth="1.6" aria-hidden="true">
          <path d="M1 1.5l5 5 5-5" />
        </svg>
      </button>
      {open && (
        <div className="menu" onClick={() => setOpen(false)}>
          {state.projects.map((p) => {
            const waiting = needsYou(state, p.id).length;
            const busy = [...state.threads, ...state.workstreams].filter((x) => x.project === p.id && x.state === "working").length;
            return (
              <Link key={p.id} to={`/p/${p.id}`} {...(p.id === project?.id && { "aria-current": "true" as const })}>
                <span className="grow">{p.name}</span>
                <span className="small" style={{ color: waiting ? "var(--orange)" : "var(--soft)" }}>
                  {p.missing ? "folder is gone" : waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} you` : busy ? `${busy} working` : "quiet"}
                </span>
              </Link>
            );
          })}
          {state.projects.length > 0 && <hr />}
          <Link to="/new-project" style={{ color: "var(--accent)" }}>
            New project
          </Link>
        </div>
      )}
    </div>
  );
}
