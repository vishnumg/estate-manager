import { type FormEvent, type ReactNode, useState } from "react";
import { dollars } from "../shared/news.ts";
import type { AppState, ListCount, ListedPlan, ListedTask, Project, TaskList, TaskListChange } from "../shared/types.ts";
import { call } from "./api.ts";
import { capital, Dot, money, Problem, Text, Top, useAction, useRead } from "./parts.tsx";
import { Link } from "./router.tsx";
import { workNow } from "./Sidebar.tsx";

/** A project's list as one line. */
export function listSays({ paused, suggested, todo, working, stuck }: ListCount): string {
  const parts = [paused && "paused", stuck && `${stuck} stuck`, working && `${working} in progress`, todo && `${todo} to do`, suggested && `${suggested} suggested`];
  return parts.filter(Boolean).join(", ") || "all done";
}

const DOTS: Record<ListedTask["status"], string> = { suggested: "", todo: "", working: "working", stuck: "failed", done: "done", dropped: "" };
const isOver = (t: ListedTask) => t.status === "done" || t.status === "dropped";

export function Tasks({ state, project }: { state: AppState; project: Project }) {
  const count = state.lists.find((l) => l.project === project.id);
  // A task's workstream says more than the list does: that it asks something, or is at another stage.
  const work = state.workstreams.filter((w) => w.project === project.id).map((w) => `${w.id} ${workNow(w)}`);
  const top = (children?: ReactNode) => (
    <Top title="Task list" sub={project.name}>
      {children}
    </Top>
  );
  if (!project.repo || state.ofr === "down")
    return (
      <>
        {top()}
        <div className="middle">
          <div className="col">
            <h1>{project.repo ? "The factory runtime is not running" : "This project is not on GitHub"}</h1>
            <p className="soft">
              {project.repo
                ? "It keeps the list and starts the tasks."
                : "A task is done when its pull request is merged, so a task list needs a repository on GitHub."}
            </p>
            {project.repo && (
              <div>
                <Link to="/setup" className="button main">
                  Check this computer
                </Link>
              </div>
            )}
          </div>
        </div>
      </>
    );
  return <List state={state} project={project} top={top} changed={`${JSON.stringify(count)} ${work.join()}`} />;
}

function List({ state, project, top, changed }: { state: AppState; project: Project; top: (children?: ReactNode) => ReactNode; changed: string }) {
  const { found: list, error: unread, read } = useRead<TaskList>(`/projects/${project.id}/tasks`, [changed]);
  const [adding, setAdding] = useState(false);
  const { busy, error, act } = useAction();
  if (!list)
    return (
      <>
        {top()}
        <div className="middle">{unread ? <Problem text={unread} /> : <p className="soft">Opening</p>}</div>
      </>
    );
  const change = async (path: string, body: unknown, method = "PATCH") => {
    await call(`/projects/${project.id}/${path}`, body, method);
    await read();
  };
  const { tasks, plans, paused } = list;
  const line = tasks.filter((t) => !isOver(t) && t.status !== "suggested");
  const suggested = tasks.filter((t) => t.status === "suggested");
  const over = tasks.filter(isOver).sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));
  const row = (t: ListedTask) => <Row key={t.number} task={t} all={tasks} state={state} project={project} change={(c) => change(`tasks/${t.number}`, c)} />;
  const open = plans.filter((p) => tasks.some((t) => t.plan === p.id && !isOver(t)));
  return (
    <>
      {top(
        <>
          {line.length > 0 && (
            <button type="button" className="button" disabled={busy} onClick={() => void act(() => change("tasks", { paused: !paused }))}>
              {paused ? "Go on" : "Pause"}
            </button>
          )}
          <button type="button" className="button main" disabled={adding} onClick={() => setAdding(true)}>
            Add task
          </button>
        </>,
      )}
      {paused && <div className="banner">Paused. A task in progress goes on, and no other starts by itself.</div>}
      {unread && <div className="banner">{unread} This is how it was last seen.</div>}
      <div className="scroll">
        <div className="page">
          <Problem text={error} />
          {adding && <Add state={state} tasks={tasks} close={() => setAdding(false)} add={(body) => change("tasks", body, "POST")} />}
          {tasks.length === 0 && !adding && (
            <p className="soft">
              Nothing is on the list yet. When a factory plans something large and you approve it, its tasks come here. The factory then does them one after
              another, each once the one before is merged. You can also add tasks yourself.
            </p>
          )}
          {line.length > 0 && (
            <section aria-label="In order">
              <h2>In order</h2>
              {line.map(row)}
            </section>
          )}
          {suggested.length > 0 && (
            <section aria-label="Suggested">
              <h2>Suggested</h2>
              <p className="soft small">Found by a factory while it did something else. They start only once you put them on the list.</p>
              {suggested.map(row)}
            </section>
          )}
          {open.map((p) => (
            <Plan key={p.id} plan={p} tasks={tasks.filter((t) => t.plan === p.id)} project={project} save={(limitUsd) => change(`plans/${p.id}`, { limitUsd })} />
          ))}
          {over.length > 0 && (
            <details open={line.length + suggested.length === 0 || undefined}>
              <summary>{over.length} done or dropped</summary>
              {over.map(row)}
            </details>
          )}
        </div>
      </div>
    </>
  );
}

function Row({ task: t, all, state, project, change }: { task: ListedTask; all: ListedTask[]; state: AppState; project: Project; change: (c: TaskListChange) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const { busy, error, act } = useAction();
  const does = (c: TaskListChange) => () => void act(() => change(c));
  const last = state.workstreams.find((w) => w.id === t.work.at(-1));
  // Its workstream has delivered, or asks something.
  const asks = t.status === "working" && last !== undefined && last.state !== "working";
  const line = all.filter((x) => x.status === "todo");
  const at = line.indexOf(t);
  const before = line[at - 1];
  const says = {
    suggested: "",
    todo: t.reason ?? "starts next",
    working:
      last?.state !== "done"
        ? last ? workNow(last) : "in progress"
        : t.pullRequests.length
          ? "its pull request waits to be merged"
          : "finished without a pull request, end its workstream to go on",
    stuck: `stuck, ${t.reason ?? ""}`,
    done: t.reason ?? "done",
    dropped: "dropped",
  }[t.status];
  const button = (label: string, c: TaskListChange, main = false) => (
    <button type="button" className={main ? "button main" : "button"} disabled={busy} onClick={does(c)}>
      {label}
    </button>
  );
  return (
    <details className="listed" aria-label={t.title}>
      <summary className="line">
        <Dot state={asks ? "asks" : DOTS[t.status]} />
        <span className="soft small">#{t.number}</span>
        <span className="grow">
          <span style={{ display: "block" }}>{t.title}</span>
          {says && <span className="soft small">{capital(says)}</span>}
        </span>
        {t.spentUsd !== undefined && <span className="soft small">{money(t.spentUsd)}</span>}
      </summary>
      <div className="col more">
        {editing ? (
          <Edit task={t} all={all} close={() => setEditing(false)} save={change} />
        ) : (
          <>
            {t.text && <Text>{t.text}</Text>}
            <p className="soft small">
              {t.addedBy ? `Added by ${t.addedBy}` : t.plan ? "From a plan" : "Suggested by a factory"}, for {t.factory}
              {t.work.map((id, i) => (
                <span key={id}>
                  {", "}
                  <Link to={`/p/${project.id}/w/${id}`}>{t.work.length > 1 ? `workstream ${i + 1}` : "workstream"}</Link>
                </span>
              ))}
              {t.pullRequests.map((url) => (
                <span key={url}>
                  {", "}
                  <a href={url} target="_blank" rel="noreferrer">
                    pull request {url.split("/").at(-1)}
                  </a>
                </span>
              ))}
            </p>
            {t.status !== "working" && t.status !== "done" && (
              <div className="row wrap">
                {t.status === "todo" && before && button("Move up", { before: before.number })}
                {t.status === "todo" && at < line.length - 1 && button("Move down", { before: line[at + 2]?.number ?? null })}
                {(t.status === "suggested" || t.status === "dropped") && button("Put on the list", { status: "todo" }, t.status === "suggested")}
                {t.status === "stuck" && button("Start again", { status: "todo" }, true)}
                {t.status === "stuck" && button("Mark as done", { status: "done" })}
                <button type="button" className="button" onClick={() => setEditing(true)}>
                  Edit
                </button>
                {t.status !== "dropped" && button("Drop", { status: "dropped" })}
              </div>
            )}
          </>
        )}
        <Problem text={error} />
      </div>
    </details>
  );
}

type Words = { title: string; text: string; waitsFor: number[] };

function Fields({ now, all, but, set }: { now: Words; all: ListedTask[]; but?: number; set: (w: Words) => void }) {
  const open = all.filter((t) => t.number !== but && ((!isOver(t) && t.status !== "suggested") || now.waitsFor.includes(t.number)));
  return (
    <>
      <label className="field">
        Title
        <input value={now.title} onChange={(e) => set({ ...now, title: e.target.value })} autoFocus />
      </label>
      <label className="field">
        What should be true when it is done?
        <textarea value={now.text} onChange={(e) => set({ ...now, text: e.target.value })} />
      </label>
      {open.length > 0 && (
        <fieldset className="field waits-for">
          <legend>Waits for</legend>
          {open.map((t) => (
            <label key={t.number} className="row">
              <input
                type="checkbox"
                checked={now.waitsFor.includes(t.number)}
                onChange={(e) => set({ ...now, waitsFor: e.target.checked ? [...now.waitsFor, t.number] : now.waitsFor.filter((n) => n !== t.number) })}
              />
              #{t.number} {t.title}
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}

function Form({ label, says, disabled, send, close, children }: { label: string; says: string; disabled: boolean; send: () => Promise<void>; close: () => void; children: ReactNode }) {
  const { busy, error, act } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act(send).then((ok) => ok && close());
  };
  return (
    <form className="card" aria-label={label} onSubmit={submit}>
      {children}
      <Problem text={error} />
      <div className="row wrap">
        <button type="submit" className="button main" disabled={busy || disabled}>
          {says}
        </button>
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Edit({ task, all, close, save }: { task: ListedTask; all: ListedTask[]; close: () => void; save: (c: TaskListChange) => Promise<void> }) {
  const [now, set] = useState<Words>({ title: task.title, text: task.text, waitsFor: task.waitsFor });
  return (
    <Form label="Change the task" says="Save" disabled={!now.title.trim()} send={() => save(now)} close={close}>
      <Fields now={now} all={all} but={task.number} set={set} />
    </Form>
  );
}

function Add({ state, tasks, close, add }: { state: AppState; tasks: ListedTask[]; close: () => void; add: (body: Words & { factory: string }) => Promise<void> }) {
  const [now, set] = useState<Words>({ title: "", text: "", waitsFor: [] });
  const [picked, setPicked] = useState(() => tasks.at(-1)?.factory ?? localStorage.getItem("estate-manager-factory") ?? "");
  const factory = (state.factories.find((f) => f.name === picked) ?? state.factories[0])?.name;
  if (!factory)
    return (
      <p>
        A factory does the tasks. <Link to="/factories">Add a factory</Link> first.
      </p>
    );
  return (
    <Form label="New task" says="Add to the list" disabled={!now.title.trim()} send={() => add({ ...now, factory })} close={close}>
      <Fields now={now} all={tasks} set={set} />
      {state.factories.length > 1 && (
        <label className="field">
          Factory
          <select className="button" value={factory} onChange={(e) => setPicked(e.target.value)}>
            {state.factories.map((f) => (
              <option key={f.name}>{f.name}</option>
            ))}
          </select>
        </label>
      )}
      <p className="soft small">It goes to the end of the list, and {factory} starts it by itself when its turn comes.</p>
    </Form>
  );
}

function Plan({ plan: p, tasks, project, save }: { plan: ListedPlan; tasks: ListedTask[]; project: Project; save: (limitUsd: number | null) => Promise<void> }) {
  const [text, setText] = useState(p.limitUsd === undefined ? "" : String(p.limitUsd));
  const { busy, error, act } = useAction();
  const next = text.trim() ? Number(text.replace(/^\s*\$/, "")) : null;
  const changes = next !== (p.limitUsd ?? null);
  return (
    <form
      className="card"
      aria-label="Plan"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => save(next));
      }}
    >
      <h2>Plan for {tasks.map((t) => `#${t.number}`).join(", ")}</h2>
      <p className="soft">
        {money(p.spentUsd)} spent{p.limitUsd !== undefined && ` of ${dollars(p.limitUsd)}`}. At the limit no other task of the plan starts.{" "}
        <Link to={`/p/${project.id}/w/${p.work}`}>Open the workstream that made it</Link>
      </p>
      <details>
        <summary>Read the plan</summary>
        <Text>{p.text}</Text>
      </details>
      <div className="row wrap" style={{ alignItems: "flex-end" }}>
        <label className="field" style={{ width: 200 }}>
          Limit for all its tasks, in $
          <input inputMode="decimal" placeholder="No limit" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit" className="button" disabled={busy || !changes || (next !== null && !(next > 0))}>
          Save limit
        </button>
      </div>
      <Problem text={error} />
    </form>
  );
}
