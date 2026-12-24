import { useState } from "react";
import type { AppState, Draft, DraftHome } from "../shared/types.ts";
import { call } from "./api.ts";
import { Problem, Top, useAction } from "./parts.tsx";
import { go, Link } from "./router.tsx";

const LAST = "estate-manager-factory-home";
const slug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Says what a factory should do. Claude turns it into a draft. */
export function NewFactory({ state }: { state: AppState }) {
  const [about, setAbout] = useState("");
  const [name, setName] = useState("");
  const [copy, setCopy] = useState("");
  const [on, setOn] = useState<DraftHome["kind"]>("github");
  // Most people keep their factories together.
  const known = state.factories.find((f) => f.github)?.github?.repo;
  const [repo, setRepo] = useState(() => localStorage.getItem(LAST) ?? known ?? "");
  const [parent, setParent] = useState("~/factories");
  const { busy, error, act } = useAction();
  const id = slug(name);
  const home: DraftHome = on === "github" ? { kind: on, repo, folder: id } : { kind: on, folder: `${parent.replace(/\/+$/, "")}/${id}` };
  return (
    <>
      <Top title="New factory" />
      <div className="scroll">
        <form
          className="page"
          style={{ gap: 26 }}
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const draft = await call<Draft>("/drafts", { name: id, about, home, ...(copy && { copy }) });
              if (on === "github") localStorage.setItem(LAST, repo.trim());
              go(`/drafts/${draft.id}${about.trim() ? "/claude" : ""}`);
            });
          }}
        >
          <div className="col" style={{ gap: 6 }}>
            <h1>What should the factory do?</h1>
            <p className="soft">Claude drafts the stages, the workers and their instructions. You change what you like, and nothing runs until you save it.</p>
          </div>
          {state.ofr === "down" && (
            <div className="banner">
              The factory runtime is not running, so a draft cannot be checked. <Link to="/setup">Check this computer</Link>
            </div>
          )}
          <label className="field">
            In your own words
            <textarea
              value={about}
              onChange={(e) => setAbout(e.target.value)}
              rows={5}
              autoFocus
              placeholder="Turn the pull requests merged each week into release notes, grouped into new, improved and fixed. Show me the notes before anything is published. Do this every Friday afternoon."
            />
          </label>
          <label className="field">
            Its name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="release-notes" autoCapitalize="none" spellCheck={false} />
            {id !== name && id && <span className="small">Its files call it {id}.</span>}
          </label>
          {state.factories.length > 0 && (
            <label className="field">
              Start from
              <select className="button" style={{ maxWidth: "none" }} value={copy} onChange={(e) => setCopy(e.target.value)}>
                <option value="">{about.trim() ? "Only my description" : "A small working factory"}</option>
                {state.factories.map((f) => (
                  <option key={f.name} value={f.name}>
                    A copy of {f.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <fieldset className="col" style={{ gap: 12 }}>
            <legend className="soft small">Where it will live</legend>
            <div className="row wrap" style={{ gap: 10 }}>
              <button type="button" className="button grow" aria-pressed={on === "github"} onClick={() => setOn("github")}>
                On GitHub
              </button>
              <button type="button" className="button grow" aria-pressed={on === "folder"} onClick={() => setOn("folder")}>
                Only on this computer
              </button>
            </div>
            {on === "github" ? (
              <label className="field">
                Repository
                <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name" autoCapitalize="none" spellCheck={false} />
                <span className="small">
                  {id ? `It gets the folder ${id}. ` : ""}Nothing goes to GitHub until you save the factory. From there it can also improve itself, with a pull request for each change.
                </span>
              </label>
            ) : (
              <label className="field">
                In the folder
                <input value={parent} onChange={(e) => setParent(e.target.value)} autoCapitalize="none" spellCheck={false} />
                <span className="small">A factory that lives only here cannot improve itself, because that needs a repository for its pull requests.</span>
              </label>
            )}
          </fieldset>
          <Problem text={error} />
          <div className="row">
            <span className="grow" />
            <Link to="/factories" className="button">
              Cancel
            </Link>
            <button type="submit" className="button main" disabled={busy || !id || !(on === "github" ? repo.trim() : parent.trim())}>
              {busy ? "Starting" : about.trim() ? "Draft it" : "Start"}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
