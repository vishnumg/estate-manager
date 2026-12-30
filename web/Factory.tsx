import { type ReactNode, useState } from "react";
import { dollars, linkTo } from "../shared/news.ts";
import { scheduleSays } from "../shared/schedule.ts";
import type { AppState, Automation, Draft, Factory, FactoryPage, FactoryStage, Project, StartsView } from "../shared/types.ts";
import { call } from "./api.ts";
import { Files } from "./Files.tsx";
import { ago, Dot, money, Problem, Top, useAction, useNow, useRead } from "./parts.tsx";
import { Quality, RoundScreen } from "./Quality.tsx";
import { placeOf } from "./Factories.tsx";
import { MissedStart } from "./Inbox.tsx";
import { go, Link } from "./router.tsx";

const TABS = [
  ["", "Overview"],
  ["files", "Files"],
  ["starts", "Starts by itself"],
  ["quality", "Quality"],
] as const;

export function FactoryScreen({ state, project, name, tab, file }: { state: AppState; project?: Project; name: string; tab: string; file: string }) {
  const factory = state.factories.find((f) => f.name === name);
  const base = `/factories/${encodeURIComponent(name)}`;
  if (!factory)
    return (
      <>
        <Top title={name} />
        <div className="middle">
          <p>
            {state.ofr === "down" ? "The factory runtime is not running." : "This factory is not here any more."} <Link to="/factories">See all factories</Link>
          </p>
        </div>
      </>
    );
  return (
    <>
      <Top title={name} sub={placeOf(factory)}>
        <Change factory={factory} />
        {project && (
          <Link to={`/p/${project.id}/new-workstream`} className="button main" onClick={() => localStorage.setItem("estate-manager-factory", name)}>
            Start a workstream
          </Link>
        )}
      </Top>
      <nav className="tabs" aria-label="Factory">
        {TABS.map(([id, title]) => (
          <Link key={id} to={id ? `${base}/${id}` : base} {...(id === tab && { "aria-current": "page" as const })}>
            {title}
          </Link>
        ))}
      </nav>
      {state.ofr === "down" && (
        <div className="banner">
          The factory runtime is not running. <Link to="/setup">Check this computer</Link>
        </div>
      )}
      {tab === "files" ? (
        <Files
          api={base}
          link={`${base}/files`}
          file={file}
          news={state.ofr}
          off={state.ofr === "down"}
          says={{ changed: "Saving checks the whole factory first.", saved: "Saved. New workstreams use it.", idle: "Changes are saved in the factory's folder. New workstreams use them." }}
          {...(factory.github && { github: (path: string) => onGitHub(factory.github as NonNullable<Factory["github"]>, path) })}
        />
      ) : tab === "starts" ? <Starts state={state} name={name} /> : tab === "quality" ? (file ? <RoundScreen name={name} id={file} key={file} /> : <Quality state={state} name={name} />) : <Overview state={state} name={name} />}
    </>
  );
}

function Overview({ state, name }: { state: AppState; name: string }) {
  const { found, error, read } = useRead<FactoryPage>(`/factories/${encodeURIComponent(name)}`, [state.ofr, JSON.stringify(state.factories)]);
  if (!found) return <div className="middle">{state.ofr === "up" && <Problem text={error} />}</div>;
  const { factory, stages, workers, scorers, secrets, network, spending, repos, commit, updates } = found;
  const usual = stages.filter((s) => !s.apart);
  const missing = secrets.filter((s) => s.state !== "set");
  return (
    <div className="scroll">
      <div className="page broad" style={{ gap: 32 }}>
        {error && state.ofr === "up" && <Problem text={error} />}
        <div className="col" style={{ gap: 6 }}>
          {factory.description && <p>{factory.description}</p>}
          <p className="soft small">
            {commit ? `At commit ${commit.slice(0, 7)}. ` : ""}Workstreams in progress keep the version that they started with.
          </p>
        </div>
        {factory.github && <FromGitHub name={name} github={factory.github} updates={updates} read={read} />}
        {missing.length > 0 && (
          <section className="card asks" aria-label="Missing secrets">
            <h2>{missing.length === 1 ? "A secret is missing" : `${missing.length} secrets are missing`}</h2>
            <p className="soft">{missing.map((s) => s.name).join(", ")}</p>
            <div>
              <Link to="/settings/secrets" className="button">
                Open Secrets
              </Link>
            </div>
          </section>
        )}
        {stages.length > 0 && (
          <section className="col" style={{ gap: 12 }} aria-label="How work moves">
            <h2>How work moves</h2>
            <ol className="stages">
              {usual.map((s) => (
                <Stage key={s.id} stage={s} />
              ))}
            </ol>
            {stages.some((s) => s.apart) && (
              <>
                <p className="soft small">Apart from ordinary work, when something else starts it:</p>
                <ol className="stages">
                  {stages.filter((s) => s.apart).map((s) => (
                    <Stage key={s.id} stage={s} />
                  ))}
                </ol>
              </>
            )}
            <details>
              <summary className="soft small">What decides where work goes next</summary>
              <dl className="ways">
                {stages.map((s) => (
                  <div key={s.id}>
                    <dt>{s.name}</dt>
                    {s.next.map((n, i) => (
                      <dd key={i}>
                        To <strong>{n.to}</strong>
                        {n.when && `: ${n.when}`}
                      </dd>
                    ))}
                    {s.asks.map((a, i) => (
                      <dd key={`a${i}`}>Can ask you: {a}</dd>
                    ))}
                  </div>
                ))}
              </dl>
            </details>
          </section>
        )}
        <section className="col" style={{ gap: 8 }} aria-label="Workers">
          <h2>Workers</h2>
          <div style={{ overflowX: "auto" }}>
            <table className="runs">
              <thead>
                <tr>
                  {["Worker", "Works on", "Model", "Skills", "Runs in"].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {workers.map((w) => (
                  <tr key={w.name}>
                    <td style={{ color: "var(--text)", fontSize: 14 }}>{w.name}</td>
                    <td>{w.name === workers[0]?.name && !w.stages.length ? "leads the work" : w.stages.join(", ") || "what the foreman gives it"}</td>
                    <td title={w.harness}>{w.model || w.harness}</td>
                    <td title={w.skills.join(", ")}>{few(w.skills) || "none"}</td>
                    <td>{w.runsIn}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {scorers.length > 0 && <p className="soft small">Judged when done: {scorers.map((s) => `${s.name} (${s.model})`).join(", ")}</p>}
        </section>
        <div className="two">
          <section className="card" aria-label="Needs">
            <h2>Needs</h2>
            <dl className="pairs">
              {secrets.map((s) => (
                <Pair key={s.name} name={s.name}>
                  <span className={s.state === "set" ? "plus" : "bad"}>{s.state === "unreadable" ? "cannot be read" : s.state}</span>
                </Pair>
              ))}
              <Pair name="Network">
                {network.reach === "any" ? "any website" : network.reach === "except" ? `any website except ${network.hosts.join(", ")}` : `only ${["GitHub, Claude", ...network.hosts].join(", ")}`}
              </Pair>
              {repos.length > 0 && <Pair name="Its own repositories">{repos.join(", ")}</Pair>}
            </dl>
          </section>
          {spending && (
            <section className="card" aria-label="Spending">
              <h2>Spending</h2>
              <dl className="pairs">
                <Pair name="This month">
                  {money(spending.monthSpentUsd)}
                  {spending.monthLimitUsd !== null && ` of ${dollars(spending.monthLimitUsd)}`}
                </Pair>
                <Pair name="Stops and asks at">{spending.taskLimitUsd === null ? "no limit" : `${dollars(spending.taskLimitUsd)} a workstream`}</Pair>
              </dl>
              <div>
                <Link to="/settings/spending">Change the limits</Link>
              </div>
            </section>
          )}
        </div>
        <div>
          <Remove name={name} />
        </div>
      </div>
    </div>
  );
}

/** Opens a draft of the factory. What it does stays as it is until the draft is saved. */
function Change({ factory }: { factory: Factory }) {
  const { busy, error, act } = useAction();
  const home = factory.github ? { kind: "github", repo: factory.github.repo, folder: factory.github.folder } : { kind: "folder", folder: factory.path };
  return (
    <>
      <Problem text={error} />
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() =>
          void act(async () => {
            const draft = await call<Draft>("/drafts", { name: factory.name, about: "", copy: factory.name, home });
            go(`/drafts/${draft.id}`);
          })
        }
      >
        Change with Claude
      </button>
    </>
  );
}

/** Which version is in use, and how a newer one comes in. */
function FromGitHub({ name, github, updates, read }: { name: string; github: NonNullable<Factory["github"]>; updates: boolean; read: () => Promise<void> }) {
  const { busy, error, act } = useAction();
  const [looked, setLooked] = useState(false);
  const at = `/factories/${encodeURIComponent(name)}`;
  return (
    <section className={`card ${github.problem ? "cut" : github.newCommit ? "asks" : ""}`} aria-label="Version">
      <h2>{github.problem ? (github.problem.unread ? "GitHub could not be read" : "The newest version cannot be used") : github.newCommit ? "A new version is waiting" : "From GitHub"}</h2>
      <p className="soft">
        {updates ? `Updates by itself when ${github.branch} changes.` : `Stays as it is until you update it from ${github.branch}.`}{" "}
        <a href={onGitHub(github)} target="_blank" rel="noreferrer">
          Open on GitHub
        </a>
      </p>
      {github.problem && <pre className="error refused">{github.problem.text}</pre>}
      <div className="row wrap">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              setLooked(false);
              await call(`${at}/update`, {});
              await read();
              setLooked(true);
            })
          }
        >
          {busy ? "Looking" : github.newCommit ? "Update now" : "Look for a new version"}
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              await call(`${at}/updates`, { on: !updates }, "PUT");
              await read();
            })
          }
        >
          {updates ? "Turn off automatic updates" : "Turn on automatic updates"}
        </button>
        {looked && !github.newCommit && !github.problem && (
          <span className="soft small" role="status">
            This is the newest version.
          </span>
        )}
      </div>
      {!github.problem && <Problem text={error} />}
    </section>
  );
}

const onGitHub = (g: NonNullable<Factory["github"]>, file = "") =>
  `https://github.com/${g.repo}/${file ? "blob" : "tree"}/${[g.branch, g.folder, file].filter(Boolean).join("/").split("/").map(encodeURIComponent).join("/")}`;

const Pair = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </>
);
const few = (all: string[]) => (all.length > 3 ? `${all.slice(0, 2).join(", ")} and ${all.length - 2} more` : all.join(", "));

const Stage = ({ stage }: { stage: FactoryStage }) => (
  <li className={stage.asks.length ? "asks" : ""}>
    <strong>{stage.name}</strong>
    <span className="soft small">{stage.worker !== stage.name && `by ${stage.worker}`}</span>
    {stage.asks.length > 0 && <span className="small can-ask">can ask you</span>}
  </li>
);

function Remove({ name }: { name: string }) {
  const [sure, setSure] = useState(false);
  const { busy, error, act } = useAction();
  if (!sure)
    return (
      <button type="button" className="button" onClick={() => setSure(true)}>
        Remove factory
      </button>
    );
  return (
    <>
      <div className="row wrap">
        <span className="soft small grow">Its folder and past work stay. Its schedules stop.</span>
        <button type="button" className="button" onClick={() => setSure(false)}>
          Keep
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void act(() => call(`/factories/${encodeURIComponent(name)}`, undefined, "DELETE")).then((ok) => ok && go("/factories"))}
        >
          Remove {name}
        </button>
      </div>
      <Problem text={error} />
    </>
  );
}

const PROVIDER: Record<string, string> = { github: "GitHub", slack: "Slack", linear: "Linear", webhook: "Webhook" };

function Starts({ state, name }: { state: AppState; name: string }) {
  const { found, error, read } = useRead<StartsView>(`/factories/${encodeURIComponent(name)}/starts`, [state.ofr, state.workstreams.length, JSON.stringify(state.factories)]);
  const now = useNow();
  if (!found) return <div className="middle">{state.ofr === "up" && <Problem text={error} />}</div>;
  return (
    <div className="scroll">
      <div className="page" style={{ gap: 20 }}>
        <p className="soft small">
          {found.automations.length ? "Times are yours. A start that the computer slept through waits for you in the Inbox." : "Nothing starts this factory by itself. Its automations folder says what does."}
        </p>
        {state.missed.filter((m) => m.factory === name).map((m) => (
          <MissedStart key={m.id} missed={{ ...m, title: found.automations.find((a) => a.name === m.automation)?.title ?? m.title }} />
        ))}
        {found.automations.map((a) => (
          <Start key={a.name} factory={name} automation={a} state={state} now={now} read={read} />
        ))}
        {found.arrivals.length > 0 && (
          <section aria-label="What arrived" className="col" style={{ gap: 8 }}>
            <h2>What arrived</h2>
            <div style={{ overflowX: "auto" }}>
              <table className="runs">
                <thead>
                  <tr>
                    {["Event", "From", "Result", "When"].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {found.arrivals.map((x) => {
                    const work = state.workstreams.find((w) => x.started.includes(w.id));
                    return (
                      <tr key={x.id}>
                        <td>{x.event}</td>
                        <td>{x.from}</td>
                        <td>{work ? <Link to={linkTo(work)}>{work.title}</Link> : x.result}</td>
                        <td>{ago(x.at, now)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function Start({ factory, automation: a, state, now, read }: { factory: string; automation: Automation; state: AppState; now: number; read: () => Promise<void> }) {
  const { busy, error, act } = useAction();
  const last = state.workstreams.filter((w) => w.factory === factory && w.automation === a.name).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
  const next = a.triggers.find((t) => t.next)?.next;
  return (
    <section className="card" aria-label={a.title}>
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 220 }}>
          <h2>{a.title}</h2>
          <p className="soft small">
            {a.triggers.map((t) => (t.cron ? scheduleSays(t.cron, t.next) : `${PROVIDER[t.provider] ?? t.provider}: ${t.event}`)).join(", ") || "Only by hand"}
            {a.target && `. Starts with ${a.target}`}
          </p>
        </div>
        <span className="row small" style={{ gap: 8 }}>
          <Dot state={a.on && !a.paused ? "done" : "stopped"} /> {a.paused ? "Paused" : a.on ? "On" : "Off"}
        </span>
        {(a.on || a.paused) && (
          <button
            type="button"
            className="button"
            disabled={busy || state.ofr === "down"}
            onClick={() =>
              void act(async () => {
                await call(`/factories/${encodeURIComponent(factory)}/starts/${encodeURIComponent(a.name)}/paused`, { paused: !a.paused }, "PUT");
                await read();
              })
            }
          >
            {a.paused ? "Resume" : "Pause"}
          </button>
        )}
        <button
          type="button"
          className="button"
          disabled={busy || state.ofr === "down"}
          onClick={() =>
            void act(async () => {
              const { id } = await call<{ id: string }>(`/factories/${encodeURIComponent(factory)}/starts/${encodeURIComponent(a.name)}`, {});
              go(`/w/${id}`);
            })
          }
        >
          Run now
        </button>
      </div>
      <p className="soft small">
        {last ? (
          <>
            Last: <Link to={linkTo(last)}>{ago(last.createdAt, now)}</Link>
          </>
        ) : (
          "Not started yet"
        )}
        {a.on && next && `. Next: ${new Date(next).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}`}
      </p>
      <Problem text={error} />
    </section>
  );
}
