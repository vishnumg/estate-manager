import { useEffect, useRef, useState } from "react";
import type { AppEvent, AppState, FeedItem, Mode, Model, Project, Question, Thread, ThreadAnswer, ThreadAsk, ThreadDetail } from "../shared/types.ts";
import { call, useEvents, useLive, useSeen } from "./api.ts";
import { Composer, Dot, FeedView, Following, Problem, Text, Top, useAction } from "./parts.tsx";
import { go } from "./router.tsx";

const MODES: [Mode, string][] = [
  ["default", "Ask before edits"],
  ["acceptEdits", "Edit freely"],
  ["plan", "Plan first"],
];

function Choices(props: { mode: Mode; model: string; set: (change: { mode?: Mode; model?: string }) => void }) {
  const [models, setModels] = useState<Model[]>([]);
  useEffect(() => void call<Model[]>("/models").then(setModels, () => {}), []);
  // Claude Code lists its own default first, under this name.
  const others = models.filter((m) => m.value !== "default");
  return (
    <>
      <select className="button" aria-label="What Claude may do" value={props.mode} onChange={(e) => props.set({ mode: e.target.value as Mode })}>
        {MODES.map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
      <select className="button" aria-label="Model" value={props.model} onChange={(e) => props.set({ model: e.target.value })}>
        <option value="">Default model</option>
        {others.map((m) => (
          <option key={m.value} value={m.value} title={m.about}>
            {m.name}
          </option>
        ))}
        {props.model && !others.some((m) => m.value === props.model) && <option value={props.model}>{props.model}</option>}
      </select>
    </>
  );
}

const saved = (): { mode: Mode; model: string } => {
  try {
    return { mode: "default", model: "", ...JSON.parse(localStorage.getItem("estate-manager-thread") ?? "{}") };
  } catch {
    return { mode: "default", model: "" };
  }
};

export function NewThread({ project }: { project: Project }) {
  const [with_, setWith] = useState(saved);
  return (
    <>
      <Top title="New thread" sub={`Claude Code in ${project.name}`} />
      <div className="scroll">
        <div className="middle">
          <div className="col">
            <h1>What should we work on?</h1>
            <Composer
              label="Message Claude Code"
              draft={`new-thread-${project.id}`}
              focus
              send={async (text) => {
                const thread = await call<Thread>("/threads", { project: project.id, text, ...with_ });
                go(`/p/${project.id}/t/${thread.id}`);
              }}
            >
              <Choices
                {...with_}
                set={(change) => {
                  const next = { ...with_, ...change };
                  setWith(next);
                  localStorage.setItem("estate-manager-thread", JSON.stringify(next));
                }}
              />
            </Composer>
            <p className="soft small">
              Works in your copy of the project, with your own Claude Code sign-in, settings and skills. Type / for commands and @ for files.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}

/** Of two copies of an item, the one that is further along. */
function later(a: FeedItem, b: FeedItem): FeedItem {
  if (a.kind === "tool" && b.kind === "tool") return a.state !== "working" ? a : b;
  if (a.kind === "text" && b.kind === "text") return a.text.length > b.text.length ? a : b;
  return b;
}
function put(feed: FeedItem[], item: FeedItem, choose: (a: FeedItem, b: FeedItem) => FeedItem = (_, b) => b): FeedItem[] {
  const at = feed.findIndex((i) => i.id === item.id);
  return at < 0 ? [...feed, item] : feed.with(at, choose(feed[at] as FeedItem, item));
}

/** A thread's conversation, read once and then kept up to date. */
function useThread(id: string): { detail: ThreadDetail | null; error: string } {
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [error, setError] = useState("");
  const { connections } = useLive();
  const early = useRef<AppEvent[] | null>([]);
  useEvents(
    (event) => {
      if ((event.type !== "item" && event.type !== "asks") || event.thread !== id) return;
      // Came while the whole was on its way. Goes on top of it.
      if (early.current) early.current.push(event);
      else setDetail((d) => d && (event.type === "item" ? { ...d, feed: put(d.feed, event.item) } : { ...d, asks: event.asks }));
    },
    [id],
  );
  useEffect(() => {
    let wanted = true;
    early.current = [];
    call<ThreadDetail>(`/threads/${id}`).then(
      (found) => {
        if (!wanted) return;
        for (const e of early.current ?? []) if (e.type === "item") found.feed = put(found.feed, e.item, later);
        const asks = early.current?.findLast((e) => e.type === "asks");
        if (asks?.type === "asks") found.asks = asks.asks;
        early.current = null;
        setDetail(found);
        setError("");
      },
      (e: Error) => wanted && setError(e.message),
    );
    return () => {
      wanted = false;
    };
  }, [id, connections]);
  return { detail, error };
}

export function ThreadScreen({ state, project, id }: { state: AppState; project: Project; id: string }) {
  const thread = state.threads.find((t) => t.id === id);
  const [repo, setRepo] = useState<{ branch: string | null; changed: number } | null>(null);
  const [naming, setNaming] = useState(false);
  useEffect(() => {
    if (thread?.state !== "working") void call<typeof repo>(`/projects/${project.id}/repo`).then(setRepo, () => {});
  }, [project.id, thread?.state]);
  if (!thread) return <Top title="This thread is not here any more" />;
  return (
    <>
      {naming ? (
        <Rename thread={thread} done={() => setNaming(false)} />
      ) : (
        <Top title={thread.title} sub="Claude Code">
          {repo?.branch && (
            <span className="soft">
              {repo.branch}, {repo.changed === 0 ? "nothing changed" : `${repo.changed} ${repo.changed === 1 ? "file" : "files"} changed`}
            </span>
          )}
          <button type="button" className="button" onClick={() => setNaming(true)}>
            Rename
          </button>
        </Top>
      )}
      <div className="talk">
        <Conversation thread={thread} folder={project.folder} label="Message Claude Code" choices />
      </div>
    </>
  );
}

/** What was said in a thread, what it asks, and where one answers. */
export function Conversation({ thread, folder, label, choices }: { thread: Thread; folder: string; label: string; choices?: boolean }) {
  const { id } = thread;
  const { detail, error } = useThread(id);
  const { error: failed, act } = useAction();
  useSeen(id, thread.updatedAt);
  const answer = (ask: ThreadAsk, a: ThreadAnswer) => call(`/threads/${id}/asks/${encodeURIComponent(ask.id)}`, a);
  const ask = detail?.asks[0];
  const only = ask?.kind === "questions" && ask.questions.length === 1 ? ask.questions[0] : undefined;
  return (
    <div className="main">
      <Following on={detail}>
        <div className="feed">
          <Problem text={error} />
          {detail && <FeedView items={detail.feed} />}
          {detail?.asks.map((a) => (
            <Ask key={a.id} ask={a} folder={folder} answer={(x) => answer(a, x)} />
          ))}
          {thread.state === "working" && (
            <p className="row soft small" style={{ gap: 8 }} role="status">
              <Dot state="working" /> Working
            </p>
          )}
        </div>
      </Following>
      <div className="bottom">
        <Problem text={failed} />
        <Composer
          key={ask ? `ask-${ask.id}` : "message"}
          label={!ask ? label : only ? "Or write another answer" : ask.kind === "plan" ? "Say what to change in the plan" : "Or say what to do instead"}
          draft={`thread-${id}`}
          send={(text) =>
            !ask
              ? call(`/threads/${id}/messages`, { text })
              : only
                ? answer(ask, { allow: true, answers: { [only.question]: text } })
                : answer(ask, { allow: false, message: text })
          }
        >
          {choices && <Choices {...thread} set={(change) => void act(() => call(`/threads/${id}`, change, "PATCH"))} />}
          {(thread.state === "working" || thread.state === "asks") && (
            <button type="button" className="button" onClick={() => void act(() => call(`/threads/${id}/stop`, {}))}>
              Stop
            </button>
          )}
        </Composer>
      </div>
    </div>
  );
}

function Rename({ thread, done }: { thread: Thread; done: () => void }) {
  const [title, setTitle] = useState(thread.title);
  const { busy, error, act } = useAction();
  return (
    <form
      className="top"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => call(`/threads/${thread.id}`, { title }, "PATCH")).then((ok) => ok && done());
      }}
      onKeyDown={(e) => e.key === "Escape" && done()}
    >
      <label className="field grow">
        <span className="hidden-label">Title</span>
        <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      <Problem text={error} />
      <button
        type="button"
        className="button"
        title="Takes it off this list. The conversation stays in Claude Code."
        onClick={() =>
          void act(async () => {
            await call(`/threads/${thread.id}`, undefined, "DELETE");
            go(`/p/${thread.project}`, true);
          })
        }
      >
        Remove
      </button>
      <button type="button" className="button" onClick={done}>
        Cancel
      </button>
      <button type="submit" className="button main" disabled={busy || !title.trim()}>
        Save
      </button>
    </form>
  );
}

function Ask({ ask, folder, answer }: { ask: ThreadAsk; folder: string; answer: (a: ThreadAnswer) => Promise<unknown> }) {
  const { busy, error, act } = useAction();
  const button = (label: string, a: ThreadAnswer, main = false) => (
    <button type="button" className={`button${main ? " main" : ""}`} disabled={busy} onClick={() => void act(() => answer(a))}>
      {label}
    </button>
  );
  if (ask.kind === "questions") return <Questions questions={ask.questions} answer={answer} />;
  if (ask.kind === "plan")
    return (
      <section className="card asks" aria-label="Plan">
        <Text>{ask.plan}</Text>
        <Problem text={error} />
        <div className="row wrap">
          <strong className="grow">Go ahead with this plan?</strong>
          {button("Approve plan", { allow: true }, true)}
        </div>
      </section>
    );
  const [first, ...more] = ask.title.split("\n");
  return (
    <section className="card asks" aria-label="Permission">
      <div className="row wrap">
        <div className="grow" style={{ flexBasis: 300 }}>
          <strong style={{ overflowWrap: "anywhere" }}>{more.length ? first : `${first}?`}</strong>
          <div className="soft small">{ask.detail || `In ${folder}`}</div>
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          {button("Deny", { allow: false })}
          {ask.always && button("Always allow", { allow: true, always: true })}
          {button("Allow", { allow: true }, true)}
        </div>
      </div>
      {more.length > 0 && <pre className="output">{ask.title}</pre>}
      <Problem text={error} />
    </section>
  );
}

function Questions({ questions, answer }: { questions: Question[]; answer: (a: ThreadAnswer) => Promise<unknown> }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const { busy, error, act } = useAction();
  const send = (all: Record<string, string[]>) =>
    void act(() => answer({ allow: true, answers: Object.fromEntries(Object.entries(all).map(([q, a]) => [q, a.join(", ")])) }));
  // One question with one answer needs no second press.
  const direct = questions.length === 1 && !questions[0]?.many;
  const toggle = (q: Question, label: string) => {
    const had = picked[q.question] ?? [];
    const now = q.many ? (had.includes(label) ? had.filter((l) => l !== label) : [...had, label]) : [label];
    const all = { ...picked, [q.question]: now };
    setPicked(all);
    if (direct) send(all);
  };
  return (
    <section className="card asks" aria-label="Question">
      {questions.map((q) => (
        <div key={q.question} className="col" style={{ gap: 10 }}>
          <strong>{q.question}</strong>
          <div className="two" style={{ gap: 10 }}>
            {q.options.map((o) => (
              <button
                key={o.label}
                type="button"
                className="pick"
                disabled={busy}
                aria-pressed={picked[q.question]?.includes(o.label) ?? false}
                onClick={() => toggle(q, o.label)}
              >
                <strong>{o.label}</strong>
                <span className="soft small">{o.description}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <Problem text={error} />
      {!direct && (
        <div className="row">
          <span className="grow" />
          <button type="button" className="button main" disabled={busy || questions.some((q) => !picked[q.question]?.length)} onClick={() => send(picked)}>
            Send answers
          </button>
        </div>
      )}
    </section>
  );
}
