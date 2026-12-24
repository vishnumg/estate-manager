import { useEffect, useRef, useState } from "react";
import type { AppState, Folder, NewProject as Ask, Project, SetupCheck } from "../shared/types.ts";
import { call } from "./api.ts";
import { Command, Dot, Problem, useAction } from "./parts.tsx";
import { go, Link } from "./router.tsx";

const NAMES = { docker: "Docker", ofr: "Factory runtime (ofr)", claude: "Claude Code", github: "GitHub" };

export function Setup() {
  const [checks, setChecks] = useState<SetupCheck[]>([]);
  const { busy, error, act } = useAction();
  const check = () => act(async () => setChecks(await call<SetupCheck[]>("/setup")));
  useEffect(() => void check(), []);
  const left = checks.filter((c) => !c.ok).length;
  return (
    <div className="scroll">
      <div className="middle">
        <div className="col" style={{ gap: 24 }}>
          <div>
            <h1>Get this computer ready</h1>
            <p className="soft">
              Factories run here, on your machine.{" "}
              {checks.length === 0 ? "Looking at what is there." : left === 0 ? "Everything is ready." : `${left === 1 ? "One thing is" : `${left} things are`} left.`}
            </p>
          </div>
          <div>
            {checks.map((c) => (
              <div key={c.id} className="line" style={{ flexWrap: "wrap" }}>
                <Dot state={c.ok ? "done" : "asks"} />
                <div className="grow">
                  <strong style={{ fontWeight: 600 }}>{NAMES[c.id]}</strong>
                  <div className="soft small">{c.text}</div>
                </div>
                {c.ok && <span className="small" style={{ color: "var(--green)" }}>Ready</span>}
                {c.command && (
                  <div style={{ flexBasis: "100%", paddingLeft: 22 }}>
                    <p className="soft small" style={{ marginBottom: 6 }}>Run this in a terminal:</p>
                    <Command>{c.command}</Command>
                  </div>
                )}
              </div>
            ))}
          </div>
          <Problem text={error} />
          <div className="row wrap">
            <span className="soft small grow">You can go on without the rest and come back.</span>
            <button type="button" className="button" disabled={busy} onClick={() => void check()}>
              {busy ? "Checking" : "Check again"}
            </button>
            <button type="button" className="button main" onClick={() => go("/new-project")}>
              Continue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const WAYS = [
  ["new", "New on GitHub"],
  ["github", "From GitHub"],
  ["folder", "Folder on this computer"],
] as const;

export function NewProject({ state }: { state: AppState }) {
  const [way, setWay] = useState<Ask["kind"]>("new");
  const [name, setName] = useState("");
  const [isPublic, setPublic] = useState(false);
  const [about, setAbout] = useState("");
  const [repo, setRepo] = useState("");
  const [folder, setFolder] = useState("");
  const { busy, error, act } = useAction();
  const ask: Ask = way === "new" ? { kind: way, name, isPublic, about } : way === "github" ? { kind: way, repo } : { kind: way, folder };
  const ready = way === "new" ? name.trim() : way === "github" ? repo.trim() : folder;
  return (
    <div className="scroll">
      <div className="middle">
        <form
          className="col"
          style={{ gap: 24 }}
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => go(`/p/${(await call<Project>("/projects", ask)).id}`));
          }}
        >
          <div>
            <h1>New project</h1>
            <p className="soft">A project is one repository, with its threads and workstreams.</p>
          </div>
          <div className="row wrap" style={{ gap: 10 }}>
            {WAYS.map(([k, label]) => (
              <button key={k} type="button" className="button grow" aria-pressed={way === k} onClick={() => setWay(k)}>
                {label}
              </button>
            ))}
          </div>
          {way === "new" && (
            <>
              <label className="field">
                Name
                <input value={name} onChange={(e) => setName(e.target.value)} autoFocus autoCapitalize="none" spellCheck={false} />
                <span className="small">Creates the repository in your GitHub account, and a copy on this computer.</span>
              </label>
              <div className="field">
                Who can see it
                <div className="row" style={{ gap: 10, color: "var(--text)" }}>
                  <button type="button" className="button" aria-pressed={!isPublic} onClick={() => setPublic(false)}>
                    Private
                  </button>
                  <button type="button" className="button" aria-pressed={isPublic} onClick={() => setPublic(true)}>
                    Public
                  </button>
                </div>
              </div>
              <label className="field">
                What is it? (optional)
                <textarea value={about} onChange={(e) => setAbout(e.target.value)} placeholder="An interactive map of the night sky" />
                <span className="small">Goes in the README, so threads and factories know what they work on.</span>
              </label>
            </>
          )}
          {way === "github" && (
            <label className="field">
              Repository
              <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name" autoFocus autoCapitalize="none" spellCheck={false} />
              <span className="small">Its address works too. It is cloned once and found again after that.</span>
            </label>
          )}
          {way === "folder" && <FolderPicker value={folder} pick={setFolder} />}
          <Problem text={error} />
          <div className="row">
            <Link to="/setup" className="small">
              Check this computer
            </Link>
            <span className="grow" />
            {state.projects.length > 0 && (
              <Link to="/" className="button">
                Cancel
              </Link>
            )}
            <button type="submit" className="button main" disabled={busy || !ready}>
              {busy ? (way === "github" ? "Cloning" : "Working") : way === "new" ? "Create project" : "Add project"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Walks through folders on the computer that runs the app. The open folder is the choice. */
export function FolderPicker({ value, pick }: { value: string; pick: (path: string) => void }) {
  const [at, setAt] = useState<Folder | null>(null);
  const [typed, setTyped] = useState(value);
  const { error, act } = useAction();
  // An answer that comes late must not replace what was typed or opened since.
  const latest = useRef(0);
  const open = (path: string) =>
    act(async () => {
      const mine = ++latest.current;
      const found = await call<Folder>(`/folders${path ? `?path=${encodeURIComponent(path)}` : ""}`);
      if (mine !== latest.current) return;
      setAt(found);
      setTyped(found.path);
      pick(found.path);
    });
  useEffect(() => void open(value), []);
  return (
    <div className="col" style={{ gap: 10 }}>
      <label className="field">
        Folder
        <input
          value={typed}
          autoCapitalize="none"
          spellCheck={false}
          onChange={(e) => {
            latest.current++;
            setTyped(e.target.value);
            pick(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            void open(typed);
          }}
        />
      </label>
      <Problem text={error} />
      {at && (
        <div className="card" style={{ gap: 0, maxHeight: 280, overflowY: "auto", padding: "6px 16px" }}>
          {at.parent && (
            <button type="button" className="link" style={{ minHeight: 40 }} onClick={() => void open(at.parent ?? "/")}>
              Up one folder
            </button>
          )}
          {at.folders.map((f) => (
            <button key={f.path} type="button" className="link row" style={{ minHeight: 40, color: "var(--text)" }} onClick={() => void open(f.path)}>
              <span className="grow">{f.name}</span>
              {f.git && <span className="soft small">Git</span>}
            </button>
          ))}
          {at.folders.length === 0 && <p className="soft small" style={{ padding: "10px 0" }}>No folders in here.</p>}
        </div>
      )}
    </div>
  );
}
