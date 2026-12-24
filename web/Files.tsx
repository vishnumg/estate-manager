import { useEffect, useState } from "react";
import type { FactoryFile, FactoryFileText } from "../shared/types.ts";
import { call } from "./api.ts";
import { Problem, useAction, useRead } from "./parts.tsx";
import { go, Link } from "./router.tsx";

/** Changed files that are not saved yet, by path. They outlive a reload, not the tab. */
type Changed = Record<string, { text: string; base: string }>;

/** The files of a factory or of a draft, to read and to change. */
export function Files(props: {
  /** Where they are read and saved, and their address in the app. */
  api: string;
  link: string;
  file: string;
  /** They are read again when this changes. */
  news: unknown;
  off?: boolean;
  /** Where a file is on GitHub, when it can change only there. */
  github?: (path: string) => string;
  says: { changed: string; saved: string; idle: string };
  onSaved?: () => void;
}) {
  const { api, link, file, news, github, says } = props;
  const key = `factory-files-${api}`;
  const { found: files, error } = useRead<FactoryFile[]>(`${api}/files`, [news]);
  const [drafts, setDrafts] = useState<Changed>(() => JSON.parse(sessionStorage.getItem(key) ?? "{}"));
  const [last, setShown] = useState<FactoryFileText | null>(null);
  const [unread, setUnread] = useState("");
  const [saved, setSaved] = useState(false);
  const { busy, error: refused, act } = useAction();
  const path = file || files?.find((f) => f.path === "factory.yaml")?.path || files?.[0]?.path || "";
  // An answer for a file that was left meanwhile does not count.
  const shown = last?.path === path ? last : null;
  useEffect(() => sessionStorage.setItem(key, JSON.stringify(drafts)), [key, drafts]);
  const open = async () => {
    try {
      const read = await call<FactoryFileText>(`${api}/file?path=${encodeURIComponent(path)}`);
      setUnread("");
      return read;
    } catch (e) {
      setUnread((e as Error).message);
      return null;
    }
  };
  useEffect(() => {
    let left = false;
    if (path) void open().then((f) => !left && setShown(f));
    return () => {
      left = true;
    };
  }, [path, api, news]);
  const changed = Object.keys(drafts);
  const text = drafts[path]?.text ?? shown?.text ?? "";
  const edit = (next: string) => {
    if (!shown) return;
    setSaved(false);
    setDrafts(({ [path]: old, ...rest }) => (next === shown.text ? rest : { ...rest, [path]: { text: next, base: old?.base ?? shown.base } }));
  };
  const save = () =>
    act(async () => {
      await call(`${api}/files`, { files: changed.map((p) => ({ path: p, ...drafts[p] })) }, "PUT");
      setShown(await open());
      setDrafts({});
      setSaved(true);
      props.onSaved?.();
    });
  const discard = async () => {
    setDrafts({});
    setShown(await open());
  };
  if (!files) return <div className="middle">{!props.off && <Problem text={error} />}</div>;
  const to = (p: string) => `${link}/${encodeURIComponent(p)}`;
  return (
    <div className="files">
      <nav aria-label="Files">
        {files.map((f) => {
          const cut = f.path.lastIndexOf("/") + 1;
          return (
            <Link key={f.path} to={to(f.path)} {...(f.path === path && { "aria-current": "page" as const })}>
              <span className="soft">{f.path.slice(0, cut)}</span>
              {f.path.slice(cut)}
              {drafts[f.path] && <span title="Changed, not saved"> ●</span>}
            </Link>
          );
        })}
      </nav>
      <div className="editor">
        <select className="button" aria-label="File" value={path} onChange={(e) => go(to(e.target.value))}>
          {files.map((f) => (
            <option key={f.path} value={f.path}>
              {f.path}
              {drafts[f.path] ? " (changed)" : ""}
            </option>
          ))}
        </select>
        {unread ? (
          <Problem text={unread} />
        ) : (
          <textarea aria-label={path} spellCheck={false} autoCapitalize="off" value={text} readOnly={!shown || busy || !!github} onChange={(e) => edit(e.target.value)} />
        )}
        {refused && (
          <pre className="error refused" role="alert">
            {refused}
          </pre>
        )}
        {github ? (
          <p className="soft small">
            These files come from GitHub, so they change there.{" "}
            <a href={github(path)} target="_blank" rel="noreferrer">
              Open this file on GitHub
            </a>
          </p>
        ) : (
          <div className="row wrap">
            <span className="soft small grow" role="status">
              {changed.length > 0 ? `${changed.length === 1 ? "One file" : `${changed.length} files`} changed. ${says.changed}` : saved ? says.saved : says.idle}
            </span>
            {changed.length > 0 && (
              <button type="button" className="button" disabled={busy} onClick={() => void discard()}>
                Discard
              </button>
            )}
            <button type="button" className="button main" disabled={busy || !changed.length || props.off} onClick={() => void save()}>
              {busy ? "Saving" : changed.length > 1 ? `Save ${changed.length} files` : "Save"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
