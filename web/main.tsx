import { Component, type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AppState, Project } from "../shared/types.ts";
import { connect, useLive } from "./api.ts";
import { Connections } from "./Connections.tsx";
import { DraftScreen } from "./Draft.tsx";
import { NewFactory } from "./NewFactory.tsx";
import { FactoryScreen } from "./Factory.tsx";
import { Factories } from "./Factories.tsx";
import { Home, ProjectSettings } from "./Home.tsx";
import { useAlerts } from "./alerts.tsx";
import { Inbox } from "./Inbox.tsx";
import { followAlerts, Phone } from "./Phone.tsx";
import { RuntimePage } from "./Runtime.tsx";
import { Secrets } from "./Secrets.tsx";
import { Spending } from "./Spending.tsx";
import { Runs } from "./Runs.tsx";
import { NewProject, Setup } from "./Start.tsx";
import { Tasks } from "./Tasks.tsx";
import { NewThread, ThreadScreen } from "./Threads.tsx";
import { Top } from "./parts.tsx";
import { go, Link, usePath } from "./router.tsx";
import { inboxCount, Sidebar } from "./Sidebar.tsx";
import { NewWorkstream, RunScreen, WorkstreamScreen } from "./Work.tsx";
import "./style.css";

const LAST = "estate-manager-project";

function App() {
  const { state, online } = useLive();
  const path = usePath();
  const [, first = "", id = "", kind = "", thing = "", , run = ""] = path.split("/").map(decodeURIComponent);
  const project = state?.projects.find((p) => first === "p" && p.id === id);
  useAlerts(state);
  const waiting = state ? inboxCount(state) : 0;

  useEffect(() => {
    document.title = `${waiting ? `(${waiting}) ` : ""}${project ? `${project.name}, ` : ""}Estate Manager`;
  }, [waiting, project?.name]);
  useEffect(() => {
    if (project) localStorage.setItem(LAST, project.id);
  }, [project?.id]);
  useEffect(() => {
    if (!state || path !== "/") return;
    const last = state.projects.find((p) => p.id === localStorage.getItem(LAST)) ?? state.projects[0];
    go(last ? `/p/${last.id}` : "/setup", true);
  }, [state, path]);

  if (!state)
    return (
      <div className="middle">
        <p className="soft">{online ? "Opening" : "Estate Manager does not answer. Is it still running?"}</p>
      </div>
    );
  if (first === "setup") return <Setup />;
  if (first === "new-project") return <NewProject state={state} />;
  const chosen = project ?? state.projects.find((p) => p.id === localStorage.getItem(LAST)) ?? state.projects[0];
  return (
    <Frame state={state} project={chosen} online={online} path={path}>
      {first === "factories" ? (
        id ? <FactoryScreen state={state} project={chosen} name={id} tab={kind} file={thing} key={id} /> : <Factories state={state} />
      ) : first === "drafts" ? (
        id === "new" ? <NewFactory state={state} key={kind} /> : <DraftScreen state={state} id={id} tab={kind} item={thing} key={id} />
      ) : first === "inbox" ? (
        <Inbox state={state} />
      ) : first === "runs" ? (
        <Runs state={state} />
      ) : first === "settings" ? (
        id === "spending" ? <Spending state={state} /> : id === "phone" ? <Phone state={state} /> : id === "connections" ? <Connections state={state} /> : id === "runtime" ? <RuntimePage state={state} /> : <Secrets state={state} />
      ) : first === "w" && id && kind === "r" ? (
        <RunScreen work={id} id={thing} key={thing} />
      ) : first === "w" && id ? (
        <WorkstreamScreen id={id} key={id} />
      ) : !project ? (
        path !== "/" && <Lost />
      ) : kind === "" ? (
        <Home state={state} project={project} />
      ) : kind === "settings" ? (
        <ProjectSettings state={state} project={project} />
      ) : kind === "tasks" ? (
        <Tasks state={state} project={project} key={id} />
      ) : kind === "new-thread" ? (
        <NewThread project={project} key={id} />
      ) : kind === "t" ? (
        <ThreadScreen state={state} project={project} id={thing} key={thing} />
      ) : kind === "new-workstream" ? (
        <NewWorkstream state={state} project={project} key={id} />
      ) : kind === "w" && run ? (
        <RunScreen project={project} work={thing} id={run} key={run} />
      ) : kind === "w" ? (
        <WorkstreamScreen project={project} id={thing} key={thing} />
      ) : (
        <Lost />
      )}
    </Frame>
  );
}

/** A fault in one screen leaves the sidebar usable. */
class Fence extends Component<{ children: ReactNode }, { fault: string }> {
  override state = { fault: "" };
  static getDerivedStateFromError(error: unknown) {
    return { fault: String(error) };
  }
  override render() {
    if (!this.state.fault) return this.props.children;
    return (
      <>
        <Top title="This screen has a fault" />
        <div className="middle">
          <div className="col">
            <p className="error">{this.state.fault}</p>
            <div>
              <button type="button" className="button" onClick={() => location.reload()}>
                Load it again
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }
}

const Lost = () => (
  <>
    <Top title="Not here" />
    <div className="middle">
      <p>
        This is not here any more. <Link to="/">Go to your project</Link>
      </p>
    </div>
  </>
);

function Frame(props: { state: AppState; project?: Project; online: boolean; path: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    addEventListener("menu", show);
    return () => removeEventListener("menu", show);
  }, []);
  useEffect(() => setOpen(false), [props.path]);
  return (
    <div className="app" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      {open && <button type="button" className="shade" aria-label="Close menu" onClick={() => setOpen(false)} />}
      <Sidebar state={props.state} project={props.project} path={props.path} open={open} />
      <main className="screen">
        {!props.online && <div className="banner">Estate Manager does not answer. This page goes on when it is back.</div>}
        {/* The parts of one factory are one screen, so what is open in it stays. */}
        <Fence key={props.path.startsWith("/factories/") ? props.path.split("/").slice(0, 4).join("/") : props.path.startsWith("/drafts/") ? props.path.split("/").slice(0, 3).join("/") : props.path}>{props.children}</Fence>
      </main>
    </div>
  );
}

connect();
followAlerts();
createRoot(document.getElementById("root") as HTMLElement).render(<App />);
