import { useEffect, useState } from "react";
import type { AppState, FoundKey, Project, SecretFor, SecretRow, SecretsView } from "../shared/types.ts";
import { call, useLive } from "./api.ts";
import { Problem, useAction } from "./parts.tsx";
import { Link } from "./router.tsx";
import { Tabs } from "./Settings.tsx";

/** A pasted token often brings a line break. Keys of several lines need theirs. */
export const tidy = (value: string) => (value.trim().includes("\n") ? value : value.trim());

/** A value being typed. It may have several lines, which a password field would lose. */
export function SecretValue(props: { label: string; value: string; change: (v: string) => void; focus?: boolean }) {
  return (
    <label className="field">
      {props.label}
      <textarea
        className="value"
        rows={1}
        value={props.value}
        autoFocus={props.focus}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        onChange={(e) => props.change(e.target.value)}
      />
    </label>
  );
}

const put = (name: string, to: SecretFor, value: string) => call(`/secrets/${encodeURIComponent(name)}`, { for: to, value: tidy(value) }, "PUT");
const nameOf = (state: AppState, repo: string) => state.projects.find((p) => p.repo === repo)?.name ?? repo;
const forSays = (state: AppState, to: SecretFor) =>
  to.kind === "everything" ? "Everything" : to.kind === "factory" ? `${to.factory} factory` : `${nameOf(state, to.repo)} project`;

function useSecrets(): { rows: SecretRow[] | null; error: string; again: () => Promise<void> } {
  const [rows, setRows] = useState<SecretRow[] | null>(null);
  const [error, setError] = useState("");
  const { state } = useLive();
  const again = async () => {
    try {
      setRows((await call<SecretsView>("/secrets")).rows);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => void again(), [state?.ofr, state?.factories.length]);
  return { rows, error, again };
}

/** What a sign-in for Claude can be called. One of them is enough. */
const LOGINS = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"];

/** Offers values that this computer has already, for names that lack one. The browser never gets the values. */
export function FoundOnComputer({ needs, saved }: { needs: { name: string; for: SecretFor }[]; saved: () => Promise<unknown> | void }) {
  const [found, setFound] = useState<FoundKey[]>([]);
  const { busy, error, act } = useAction();
  const all = needs.flatMap((n) => (LOGINS.includes(n.name) ? LOGINS.map((name) => ({ ...n, name })) : [n]));
  const names = [...new Set(all.map((n) => n.name))].join();
  useEffect(() => {
    let here = true;
    setFound([]);
    if (names) void call<FoundKey[]>(`/found-keys?names=${names}`).then((f) => here && setFound(f), () => {});
    return () => void (here = false);
  }, [names]);
  const offers = found.flatMap((f) => all.filter((n) => n.name === f.name).map((n) => ({ ...f, for: n.for })));
  if (!offers.length) return null;
  return (
    <section className="card" aria-label="Found on this computer">
      <h2>Found on this computer</h2>
      <p className="soft">These are here already. Using one saves a copy for your factories.</p>
      {offers.map((o) => (
        <div key={JSON.stringify(o)} className="row" role="group" aria-label={o.name}>
          <div className="grow" style={{ overflowWrap: "anywhere" }}>
            <span className="mono">{o.name}</span>
            <div className="soft small">
              {fromSays(o)}
              {o.for.kind === "factory" && `. Used by ${o.for.factory}`}
            </div>
          </div>
          <button type="button" className="button" disabled={busy} onClick={() => void act(async () => (await call("/found-keys", o), await saved()))}>
            Use it
          </button>
        </div>
      ))}
      <Problem text={error} />
    </section>
  );
}

function fromSays({ name, from, place = "" }: FoundKey): string {
  if (from === "gh") return "Your GitHub sign-in in gh. It can usually change every repository that you can";
  const [kind, ...rest] = place.split(":");
  const where = rest.join(":");
  const says = from === "shell" ? "Set in your terminal" : `Saved in SuperQode Web${place && `, for the ${kind} ${kind === "factory" ? where.split("/").filter(Boolean).at(-1) : where}`}`;
  return name === "ANTHROPIC_API_KEY" ? `${says}. Its use is billed apart from a Claude subscription` : says;
}

/** `fixed` is a known name and place, whose value is set or replaced. */
function SecretForm(props: { state: AppState; fixed?: { name?: string; for: SecretFor }; done: () => Promise<void> | void; cancel: () => void }) {
  const { state, fixed } = props;
  const repos = state.projects.flatMap((p) => (p.repo ? [{ repo: p.repo, name: p.name }] : []));
  const [name, setName] = useState(fixed?.name ?? "");
  const [value, setValue] = useState("");
  const [kind, setKind] = useState<SecretFor["kind"]>("everything");
  const [factory, setFactory] = useState(state.factories[0]?.name ?? "");
  const [repo, setRepo] = useState(repos[0]?.repo ?? "");
  const { busy, error, act } = useAction();
  const to: SecretFor = fixed?.for ?? (kind === "factory" ? { kind, factory } : kind === "project" ? { kind, repo } : { kind });
  return (
    <form
      className="card"
      aria-label={fixed?.name ? `Value for ${fixed.name}` : "Add a secret"}
      onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await put(name.trim(), to, value);
          await props.done();
        });
      }}
    >
      <h2>{fixed?.name ? `${fixed.name}, for ${forSays(state, to).replace(/^E/, "e")}` : "Add a secret"}</h2>
      {!fixed?.name && (
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} />
        </label>
      )}
      <SecretValue label="Value" value={value} change={setValue} focus={!!fixed?.name} />
      {!fixed && (
        <div className="field" role="group" aria-label="Who gets it">
          Who gets it
          <div className="row wrap" style={{ gap: 10 }}>
            <button type="button" className="button" aria-pressed={kind === "everything"} onClick={() => setKind("everything")}>
              Everything
            </button>
            <button type="button" className="button" aria-pressed={kind === "factory"} disabled={!factory} onClick={() => setKind("factory")}>
              One factory
            </button>
            <button type="button" className="button" aria-pressed={kind === "project"} disabled={!repo} onClick={() => setKind("project")}>
              One project
            </button>
            {kind === "factory" && (
              <select className="button" aria-label="Which factory" value={factory} onChange={(e) => setFactory(e.target.value)}>
                {state.factories.map((f) => (
                  <option key={f.name}>{f.name}</option>
                ))}
              </select>
            )}
            {kind === "project" && (
              <select className="button" aria-label="Which project" value={repo} onChange={(e) => setRepo(e.target.value)}>
                {repos.map((r) => (
                  <option key={r.repo} value={r.repo}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      )}
      <Problem text={error} />
      <div className="row wrap">
        <span className="soft small grow">Used from the next run on. Nothing has to restart.</span>
        <button type="button" className="button" onClick={props.cancel}>
          Cancel
        </button>
        <button type="submit" className="button main" disabled={busy || !name.trim() || !value.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}

const STATES = { set: "Set", environment: "Set where ofr starts", infisical: "From Infisical", missing: "Missing", unreadable: "Cannot be read" };

/** The buttons of one secret. Removing asks once more. */
function Change({ row, replace, removed }: { row: SecretRow; replace: () => void; removed: () => Promise<void> }) {
  const [sure, setSure] = useState(false);
  const { busy, error, act } = useAction();
  if (sure)
    return (
      <span className="row" style={{ gap: 14, justifyContent: "flex-end" }}>
        <button type="button" className="link" onClick={() => setSure(false)}>
          Keep
        </button>
        <button
          type="button"
          className="link"
          style={{ color: "var(--red)" }}
          disabled={busy}
          onClick={() =>
            void act(async () => {
              await call(`/secrets/${encodeURIComponent(row.name)}`, { for: row.for }, "DELETE");
              await removed();
            })
          }
        >
          {error ? "Try again" : "Remove for good"}
        </button>
      </span>
    );
  return (
    <span className="row" style={{ gap: 14, justifyContent: "flex-end" }}>
      <button type="button" className="link" aria-label={`${row.state === "set" ? "Replace" : "Set"} ${row.name}`} onClick={replace}>
        {row.state === "set" ? "Replace" : "Set"}
      </button>
      {row.state === "set" && (
        <button type="button" className="link" aria-label={`Remove ${row.name}`} onClick={() => setSure(true)}>
          Remove
        </button>
      )}
    </span>
  );
}

export function Secrets({ state }: { state: AppState }) {
  const { rows, error, again } = useSecrets();
  const [editing, setEditing] = useState<SecretRow | "new" | null>(null);
  return (
    <>
      <Tabs at="secrets">
        <button type="button" className="button main" disabled={state.ofr === "down" || editing === "new"} onClick={() => setEditing("new")}>
          Add a secret
        </button>
      </Tabs>
      {state.ofr === "down" && (
        <div className="banner">
          The factory runtime is not running, and it keeps the secrets. <Link to="/setup">Check this computer</Link>
        </div>
      )}
      <div className="scroll">
        <div className="page broad">
          <p className="soft">Values stay on this computer. They can be replaced or removed, never read back.</p>
          {editing && (
            <SecretForm
              key={editing === "new" ? "new" : `${editing.name} ${JSON.stringify(editing.for)}`}
              state={state}
              {...(editing !== "new" && { fixed: editing })}
              cancel={() => setEditing(null)}
              done={async () => {
                await again();
                setEditing(null);
              }}
            />
          )}
          {state.ofr === "up" && <Problem text={error} />}
          <FoundOnComputer needs={rows?.filter((r) => r.state === "missing") ?? []} saved={again} />
          {rows?.length === 0 && <p className="soft">None yet. What your factories need shows here.</p>}
          {!!rows?.length && (
            <div style={{ overflowX: "auto" }}>
              <table className="runs">
                <thead>
                  <tr>
                    {["Name", "For", "Used by", "State", ""].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.name} ${r.state} ${JSON.stringify(r.for)}`}>
                      <td className="mono" style={{ color: "var(--text)" }}>
                        {r.name}
                      </td>
                      <td>{forSays(state, r.for)}</td>
                      <td style={{ whiteSpace: "normal" }}>{r.usedBy.join(", ") || "Nothing yet"}</td>
                      <td title={r.error} style={r.state === "missing" || r.state === "unreadable" ? { color: "var(--orange)" } : {}}>
                        {STATES[r.state]}
                      </td>
                      <td style={{ paddingRight: 0 }}>
                        <Change row={r} replace={() => setEditing(r)} removed={again} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="soft small">When a name is set more than once, the project's own value wins, then the factory's, then the one for everything.</p>
        </div>
      </div>
    </>
  );
}

/** Values that only the workstreams of this project get. */
export function ProjectSecrets({ state, project }: { state: AppState; project: Project }) {
  const { rows, error, again } = useSecrets();
  const [editing, setEditing] = useState<SecretRow | "new" | null>(null);
  const { repo } = project;
  const mine = rows?.filter((r) => r.for.kind === "project" && r.for.repo.toLowerCase() === repo?.toLowerCase()) ?? [];
  return (
    <section className="col" aria-label="Secrets for this project">
      <h2>Secrets for this project</h2>
      {!repo ? (
        <p className="soft">A project needs a GitHub repository to have secrets of its own.</p>
      ) : state.ofr === "down" ? (
        <p className="soft">The factory runtime keeps them, and it is not running.</p>
      ) : (
        <>
          <Problem text={error} />
          {mine.map((r) => (
            <div key={r.name} className="line">
              <span className="grow">
                <span className="mono" style={{ display: "block" }}>
                  {r.name}
                </span>
                <span className="soft small">Used here instead of the shared one</span>
              </span>
              <Change row={r} replace={() => setEditing(r)} removed={again} />
            </div>
          ))}
          {editing ? (
            <SecretForm
              key={editing === "new" ? "new" : editing.name}
              state={state}
              fixed={editing === "new" ? { for: { kind: "project", repo } } : editing}
              cancel={() => setEditing(null)}
              done={async () => {
                await again();
                setEditing(null);
              }}
            />
          ) : (
            <div>
              <button type="button" className="button" onClick={() => setEditing("new")}>
                Add a secret
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
