import { isWork, linkTo, needsYou } from "../shared/news.ts";
import type { AppState, Project, Thread, Workstream } from "../shared/types.ts";
import { call } from "./api.ts";
import { ago, Dot, money, Problem, Top, useAction, useNow } from "./parts.tsx";
import { go, Link } from "./router.tsx";
import { ProjectSecrets } from "./Secrets.tsx";
import { threadSays, workSays } from "./Sidebar.tsx";
import { listSays } from "./Tasks.tsx";

function Line({ item, now }: { item: Thread | Workstream; now: number }) {
  const says = isWork(item) ? (item.asks[0]?.prompt ?? workSays(item)) : (item.waits ?? threadSays(item));
  return (
    <Link to={linkTo(item)} className="line">
      <Dot state={item.state} />
      <span className="grow">
        <span style={{ display: "block" }}>{item.title}</span>
        <span className="soft small">{says}</span>
      </span>
      <span className="soft small">{isWork(item) && item.state === "working" ? money(item.spentUsd) : ago(item.updatedAt, now)}</span>
    </Link>
  );
}

export function Home({ state, project }: { state: AppState; project: Project }) {
  const now = useNow();
  const base = `/p/${project.id}`;
  const mine = [...state.workstreams, ...state.threads].filter((x) => x.project === project.id);
  const waiting = needsYou(state, project.id);
  const rest = mine.filter((x) => !waiting.includes(x)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const sections: [string, (Thread | Workstream)[]][] = [
    ["Needs you", waiting],
    ["Working", rest.filter((x) => x.state === "working")],
    ["Delivered", rest.filter((x) => isWork(x) && x.state === "done")],
    ["Earlier", rest.filter((x) => x.state !== "working" && !(isWork(x) && x.state === "done"))],
  ];
  const list = state.lists.find((l) => l.project === project.id);
  const cards = (
    <div className="two">
      <div className="card">
        <h2>New thread</h2>
        <p className="soft grow">One conversation with Claude Code in this project.</p>
        <div>
          <Link to={`${base}/new-thread`} className="button main">
            Start thread
          </Link>
        </div>
      </div>
      <div className="card">
        <h2>New workstream</h2>
        <p className="soft grow">Hand a job to one of your factories.</p>
        <div>
          <Link to={`${base}/new-workstream`} className="button">
            Choose a factory
          </Link>
        </div>
      </div>
    </div>
  );
  return (
    <>
      <Top title={project.name} sub={project.repo ?? project.folder}>
        <Link to={`${base}/settings`} className="button">
          Project settings
        </Link>
      </Top>
      {project.missing && <div className="banner">The folder {project.folder} is no longer there. Threads need it.</div>}
      <div className="scroll">
        {mine.length === 0 ? (
          <div className="middle">
            <div style={{ maxWidth: 760 }}>{cards}</div>
          </div>
        ) : (
          <div className="page">
            {cards}
            {list && (
              <Link to={`${base}/tasks`} className="line">
                <Dot state={list.stuck ? "failed" : list.working ? "working" : ""} />
                <span className="grow">Task list</span>
                <span className="soft small">{listSays(list)}</span>
              </Link>
            )}
            {sections.map(
              ([name, items]) =>
                items.length > 0 && (
                  <section key={name}>
                    <h2>{name}</h2>
                    {items.slice(0, 30).map((x) => (
                      <Line key={x.id} item={x} now={now} />
                    ))}
                  </section>
                ),
            )}
          </div>
        )}
      </div>
    </>
  );
}

export function ProjectSettings({ state, project }: { state: AppState; project: Project }) {
  const { busy, error, act } = useAction();
  return (
    <>
      <Top title="Project settings" sub={project.name}>
        <Link to={`/p/${project.id}`} className="button">
          Back to the project
        </Link>
      </Top>
      <div className="scroll">
        <div className="page">
          <dl className="pairs">
            <dt>Folder</dt>
            <dd>{project.folder}</dd>
            <dt>GitHub</dt>
            <dd>{project.repo ?? "Not connected"}</dd>
          </dl>
          <ProjectSecrets state={state} project={project} />
          <section className="card">
            <h2>Remove this project</h2>
            <p className="soft">
              It leaves Estate Manager, with its list of threads. The folder, the repository, the conversations in Claude Code and the
              factories' work stay.
            </p>
            <Problem text={error} />
            <div>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await call(`/projects/${project.id}`, undefined, "DELETE");
                    go("/", true);
                  })
                }
              >
                Remove project
              </button>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
