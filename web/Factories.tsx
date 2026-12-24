import { useState } from "react";
import type { AppState } from "../shared/types.ts";
import { call } from "./api.ts";
import { Problem, Top, useAction } from "./parts.tsx";
import { FolderPicker } from "./Start.tsx";
import { Link } from "./router.tsx";

export function Factories({ state }: { state: AppState }) {
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const { busy, error, act } = useAction();
  const down = state.ofr === "down";
  return (
    <>
      <Top title="Factories">
        <button type="button" className="button main" disabled={down || adding} onClick={() => setAdding(true)}>
          Add a factory
        </button>
      </Top>
      {down && (
        <div className="banner">
          The factory runtime is not running. <Link to="/setup">Check this computer</Link>
        </div>
      )}
      <div className="scroll">
        <div className="page">
          {adding && (
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault();
                void act(() => call("/factories", { path })).then((ok) => ok && setAdding(false));
              }}
            >
              <h2>Add a factory from a folder</h2>
              <p className="soft">Choose the folder that holds factory.yaml. Changes to its files are used from the next workstream on.</p>
              <FolderPicker value="" pick={setPath} />
              <Problem text={error} />
              <div className="row">
                <span className="grow" />
                <button type="button" className="button" onClick={() => setAdding(false)}>
                  Cancel
                </button>
                <button type="submit" className="button main" disabled={busy || !path}>
                  {busy ? "Checking" : "Add factory"}
                </button>
              </div>
            </form>
          )}
          {state.factories.length === 0 && !adding && (
            <p className="soft">{down ? "Your factories show here when the runtime is back." : "None yet. A factory is a folder with Open Factory Spec files."}</p>
          )}
          {state.factories.map((f) => {
            const busyNow = state.workstreams.filter((w) => w.factory === f.name && !w.finishedAt && w.state !== "done").length;
            return (
              <section key={f.name} className="card" aria-label={f.name}>
                <div className="row wrap">
                  <h2 className="grow">{f.name}</h2>
                  <span className="soft small">
                    {f.workers} {f.workers === 1 ? "worker" : "workers"}
                    {busyNow > 0 && `, ${busyNow} at work`}
                  </span>
                </div>
                {f.description && <p>{f.description}</p>}
                <p className="soft mono" style={{ overflowWrap: "anywhere" }}>{f.path}</p>
                <Remove name={f.name} />
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}

function Remove({ name }: { name: string }) {
  const [sure, setSure] = useState(false);
  const { busy, error, act } = useAction();
  if (!sure)
    return (
      <button type="button" className="link" onClick={() => setSure(true)}>
        Remove
      </button>
    );
  return (
    <>
      <div className="row wrap">
        <span className="soft small grow">Its folder and past work stay. Its schedules stop.</span>
        <button type="button" className="button" onClick={() => setSure(false)}>
          Keep
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => void act(() => call(`/factories/${encodeURIComponent(name)}`, undefined, "DELETE"))}>
          Remove {name}
        </button>
      </div>
      <Problem text={error} />
    </>
  );
}
