import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import type { DiffFile, FeedItem } from "../shared/types.ts";
import { call } from "./api.ts";

export const Dot = ({ state }: { state: string }) => <span className={`dot ${state}`} aria-hidden="true" />;

/** The bar on top of a screen. On a phone it also opens the sidebar. */
export function Top({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="top">
      <button type="button" className="menu-button" aria-label="Menu" onClick={() => dispatchEvent(new Event("menu"))}>
        <svg width="20" height="14" viewBox="0 0 20 14" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M0 1h20M0 7h20M0 13h20" />
        </svg>
      </button>
      {typeof title === "string" ? <h1 title={title}>{title}</h1> : title}
      {sub && <span className="soft">{sub}</span>}
      {children && <div className="right">{children}</div>}
    </header>
  );
}

export const Problem = ({ text }: { text: string }) =>
  text ? (
    <p className="error" role="alert">
      {text}
    </p>
  ) : null;

/** Runs one thing at a time, and keeps what went wrong. */
export function useAction(): { busy: boolean; error: string; act: (f: () => Promise<unknown>) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const act = async (f: () => Promise<unknown>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await f();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, act };
}

/** Reads something, and again when one of `deps` changes. */
export function useRead<T>(path: string, deps: unknown[]): { found: T | null; error: string; read: () => Promise<void> } {
  const [found, setFound] = useState<T | null>(null);
  const [error, setError] = useState("");
  const read = async () => {
    try {
      setFound(await call<T>(path));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => void read(), [path, ...deps]);
  return { found, error, read };
}

/** What changes in some files, line by line. */
export const Diff = ({ files }: { files: DiffFile[] }) =>
  files.map((f) => (
    <div key={f.path}>
      <code className="small">{f.path}</code>
      <div className="diff">
        {f.lines.map((l, i) => (
          <div key={i} className={l.sign === "+" ? "plus" : l.sign === "-" ? "minus" : ""}>
            {l.sign} {l.text}
          </div>
        ))}
      </div>
    </div>
  ));

/** Model output. Pictures are links, so opening a thread never loads something from elsewhere. */
export const Text = ({ children }: { children: string }) => (
  <div className="text">
    <Markdown
      remarkPlugins={[gfm]}
      components={{
        a: ({ href, children: c }) => (
          <a href={href} target="_blank" rel="noreferrer">
            {c}
          </a>
        ),
        img: ({ src, alt }) => (
          <a href={String(src ?? "")} target="_blank" rel="noreferrer">
            {alt || "Picture"}
          </a>
        ),
      }}
    >
      {children}
    </Markdown>
  </div>
);

export function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="command">
      <code>{children}</code>
      <button
        type="button"
        className="button"
        onClick={() => void navigator.clipboard.writeText(children).then(() => setCopied(true))}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

type Tool = Extract<FeedItem, { kind: "tool" }>;

function ToolLine({ item }: { item: Tool }) {
  const count = (sign: string) => item.diff?.filter((l) => l.sign === sign).length ?? 0;
  const head = (
    <>
      <span className={item.state === "failed" ? "bad" : item.state === "working" ? "working" : ""}>{item.name}</span>
      <span className="target">{item.target.split("\n")[0]}</span>
      {item.diff && (
        <span>
          <span className="plus">+{count("+")}</span> <span className="minus">-{count("-")}</span>
        </span>
      )}
      {item.state === "failed" && <span className="bad">failed</span>}
    </>
  );
  const more = item.output || item.diff || item.target.includes("\n");
  if (!more) return <div className="tool"><div className="head">{head}</div></div>;
  return (
    <details className="tool" open={(item.diff?.length ?? 99) <= 12 || undefined}>
      <summary>{head}</summary>
      {item.target.includes("\n") && <pre className="output">{item.target}</pre>}
      {item.diff && (
        <div className="diff">
          {item.diff.map((l, i) => (
            <div key={i} className={l.sign === "+" ? "plus" : "minus"}>
              {l.sign} {l.text}
            </div>
          ))}
        </div>
      )}
      {item.output && <pre className="output">{item.output}</pre>}
    </details>
  );
}

/** What was said and done, in order. Tool calls that follow each other stand together. */
export function FeedView({ items }: { items: FeedItem[] }) {
  const groups: (FeedItem | Tool[])[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (item.kind !== "tool") groups.push(item);
    else if (Array.isArray(last)) last.push(item);
    else groups.push([item]);
  }
  return groups.map((g) => {
    if (Array.isArray(g))
      return (
        <div className="tools" key={g[0]?.id}>
          {g.map((t) => (
            <ToolLine key={t.id} item={t} />
          ))}
        </div>
      );
    if (g.kind === "me") return <div className="me" key={g.id}>{g.text}</div>;
    if (g.kind === "text") return <Text key={g.id}>{g.text}</Text>;
    if (g.kind === "tool") return null;
    return (
      <p key={g.id} className={g.kind === "error" ? "error" : "soft small"}>
        {g.text}
      </p>
    );
  });
}

/** A scrolling area that stays at its end while new things come in, unless one scrolled up. */
export function Following({ children, on }: { children: ReactNode; on: unknown }) {
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [on]);
  // The keyboard of a phone, a growing composer or a turned screen change the room there is.
  useEffect(() => {
    const b = box.current;
    if (!b) return;
    const watch = new ResizeObserver(() => {
      if (atEnd.current) b.scrollTop = b.scrollHeight;
    });
    watch.observe(b);
    if (b.firstElementChild) watch.observe(b.firstElementChild);
    return () => watch.disconnect();
  }, []);
  return (
    <div
      className="scroll"
      ref={box}
      onScroll={(e) => {
        const b = e.currentTarget;
        atEnd.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80;
      }}
    >
      {children}
    </div>
  );
}

/** Facts beside a conversation. On a phone they follow it. */
export const Side = ({ children, inside }: { children: ReactNode; inside?: boolean }) => (
  <aside className={`side${inside ? " inside" : ""}`} aria-label="Facts">
    {children}
  </aside>
);

/** Where one writes. What is not sent yet is kept for this tab, under `draft`. */
export function Composer(props: {
  label: string;
  draft: string;
  send: (text: string) => Promise<unknown>;
  children?: ReactNode;
  focus?: boolean;
}) {
  const [text, setText] = useState(() => sessionStorage.getItem(props.draft) ?? "");
  const { busy, error, act } = useAction();
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (text) sessionStorage.setItem(props.draft, text);
    else sessionStorage.removeItem(props.draft);
  }, [text, props.draft]);
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    b.style.height = "0";
    b.style.height = `${Math.max(b.scrollHeight, 24)}px`;
  }, [text]);
  const send = async () => {
    if (!text.trim()) return;
    if (
      await act(async () => {
        await props.send(text);
        sessionStorage.removeItem(props.draft);
      })
    )
      setText("");
  };
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <textarea
        ref={box}
        rows={1}
        aria-label={props.label}
        placeholder={props.label}
        value={text}
        autoFocus={props.focus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // On a phone, Enter is the only way to a new line.
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || matchMedia("(pointer: coarse)").matches) return;
          e.preventDefault();
          void send();
        }}
      />
      <Problem text={error} />
      <div className="row wrap">
        {props.children}
        <button type="submit" className="button main" disabled={busy || !text.trim()}>
          Send
        </button>
      </div>
    </form>
  );
}

const minute = 60_000;
/** The time now, again every half minute. */
export function useNow(): number {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), minute / 2);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function ago(iso: string, now: number): string {
  const [then, today] = [new Date(iso), new Date(now)];
  const minutes = Math.floor((now - then.getTime()) / minute);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (then.toDateString() === today.toDateString()) return clock(iso);
  if (then.toDateString() === new Date(now - 24 * 60 * minute).toDateString()) return "Yesterday";
  return then.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
export const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export function lasted(from: string, to: number | string): string {
  const seconds = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  if (seconds < 60) return "under a minute";
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
export const money = (usd: number) => `$${usd.toFixed(2)}`;
export const bytes = (n: number) =>
  n < 1_000 ? `${n} bytes` : n < 999_500 ? `${Math.round(n / 1_000)} KB` : `${(n / 1_000_000).toFixed(1)} MB`;
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
