import { useState } from "react";
import type { AppState, Factory } from "../shared/types.ts";
import { call } from "./api.ts";
import { Dot, Problem, Top, useAction } from "./parts.tsx";
import { FolderPicker } from "./Start.tsx";
import { go, Link } from "./router.tsx";

export function Factories({ state }: { state: AppState }) {
  const [adding, setAdding] = useState(false);
  const down = state.ofr === "down";
  return (
    <>
      <Top title="Factories">
        <button type="button" className="button" disabled={down || adding} onClick={() => setAdding(true)}>
          Add a factory
        </button>
        <Link to="/drafts/new" className="button main">
          New factory
        </Link>
      </Top>
      {down && (
        <div className="banner">
          The factory runtime is not running. <Link to="/setup">Check this computer</Link>
        </div>
      )}
      <div className="scroll">
        <div className="page">
          {adding && <Add cancel={() => setAdding(false)} />}
          {state.drafts.length > 0 && (
            <section aria-label="Drafts" className="col" style={{ gap: 4 }}>
              <h2>Drafts</h2>
              {state.drafts.map((d) => {
                const thread = state.threads.find((t) => t.id === d.thread);
                return (
                  <Link key={d.id} to={`/drafts/${d.id}`} className="line">
                    <Dot state={thread?.state === "working" || thread?.state === "asks" ? thread.state : "stopped"} />
                    <span className="grow">{d.name}</span>
                    <span className="soft small">
                      {thread?.state === "working" ? "Claude works on it" : thread?.state === "asks" ? "needs you" : d.saved ? (d.saved.url ? "sent to GitHub" : "saved") : d.changes ? "changes that are not saved" : "not saved yet"}
                    </span>
                  </Link>
                );
              })}
            </section>
          )}
          {state.factories.length === 0 && !adding && (
            <p className="soft">{down ? "Your factories show here when the runtime is back." : "None yet. Describe one and Claude drafts it, or add one that exists."}</p>
          )}
          {state.factories.map((f) => {
            const busyNow = state.workstreams.filter((w) => w.factory === f.name && !w.finishedAt && w.state !== "done").length;
            return (
              <section key={f.name} className="card" aria-label={f.name}>
                <div className="row wrap">
                  <h2 className="grow">
                    <Link to={`/factories/${encodeURIComponent(f.name)}`}>{f.name}</Link>
                  </h2>
                  <span className="soft small">
                    {f.workers} {f.workers === 1 ? "worker" : "workers"}
                    {busyNow > 0 && `, ${busyNow} at work`}
                  </span>
                </div>
                {f.description && <p>{f.description}</p>}
                <p className="soft mono" style={{ overflowWrap: "anywhere" }}>{placeOf(f)}</p>
                {f.github?.problem ? <p className="small bad">{f.github.problem.unread ? "GitHub could not be read" : "Its newest version cannot be used"}</p> : f.github?.newCommit && <p className="small can-ask">A new version is waiting</p>}
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}

export const placeOf = (f: Factory) => (f.github ? [f.github.repo, f.github.folder].filter(Boolean).join("/") : f.path);

function Add({ cancel }: { cancel: () => void }) {
  const [way, setWay] = useState<"github" | "folder">("github");
  const [github, setGithub] = useState("");
  const [path, setPath] = useState("");
  const { busy, error, act } = useAction();
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          const added = await call<Factory>("/factories", way === "github" ? { github } : { path });
          go(`/factories/${encodeURIComponent(added.name)}`);
        });
      }}
    >
      <h2>Add a factory</h2>
      <div className="row wrap" style={{ gap: 10 }}>
        <button type="button" className="button grow" aria-pressed={way === "github"} onClick={() => setWay("github")}>
          From GitHub
        </button>
        <button type="button" className="button grow" aria-pressed={way === "folder"} onClick={() => setWay("folder")}>
          Folder on this computer
        </button>
      </div>
      {way === "github" ? (
        <label className="field">
          Repository and folder
          <input value={github} onChange={(e) => setGithub(e.target.value)} placeholder="owner/name/folder" autoFocus autoCapitalize="none" spellCheck={false} />
          <span className="small">
            The folder&apos;s address on GitHub works too. New versions are used by themselves. Whoever can change that folder decides what the factory does, so add only those you trust.
          </span>
        </label>
      ) : (
        <>
          <p className="soft small">Choose the folder that holds factory.yaml. Changes to its files are used from the next workstream on.</p>
          <FolderPicker value="" pick={setPath} />
        </>
      )}
      <Problem text={error} />
      <div className="row">
        <span className="grow" />
        <button type="button" className="button" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="button main" disabled={busy || !(way === "github" ? github.trim() : path)}>
          {busy ? "Checking" : "Add factory"}
        </button>
      </div>
    </form>
  );
}
