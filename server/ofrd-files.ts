import { isDeepStrictEqual } from "node:util";
import { parse } from "smol-toml";
import { Problem } from "./errors.ts";

/** ofrd's two files, changed line by line, so that what a person wrote around a setting stays. */
export type Toml = Record<string, unknown>;

/** The settings in front of the first table, and the tables. */
export function split(text: string): { head: string[]; rest: string[] } {
  const lines = text ? text.replace(/\n$/, "").split("\n") : [];
  const tables = lines.findIndex((l) => /^\s*\[/.test(l));
  return tables < 0 ? { head: lines, rest: [] } : { head: lines.slice(0, tables), rest: lines.slice(tables) };
}

const at = (part: string[], name: string) => part.findIndex((l) => new RegExp(`^\\s*${name}\\s*=`).test(l));

export function set(part: string[], name: string, value: string): void {
  const line = at(part, name);
  const comment = line < 0 ? "" : (/\s+#[^"']*$/.exec(part[line] ?? "")?.[0] ?? "");
  if (line >= 0) part[line] = `${name} = ${value}${comment}`;
  else part.splice(part.findLastIndex((l) => l.trim()) + 1, 0, `${name} = ${value}`);
}

/** Sets or, with null, removes settings in front of the tables. */
export function withSettings(text: string, wanted: Record<string, string | null>): { after: string; fits: boolean } {
  const { head, rest } = split(text);
  for (const [name, value] of Object.entries(wanted)) {
    if (value !== null) set(head, name, JSON.stringify(value));
    else if (at(head, name) >= 0) head.splice(at(head, name), 1);
  }
  const expected = parse(text) as Toml;
  for (const [name, value] of Object.entries(wanted)) {
    if (value === null) delete expected[name];
    else expected[name] = value;
  }
  return checked([...head, ...rest], expected);
}

/** Writes or, with null, removes a table such as `secrets.infisical`. */
export function withTable(text: string, name: string, wanted: Record<string, string> | null): { after: string; fits: boolean } {
  const { head, rest } = split(text);
  const start = rest.findIndex((l) => l.replace(/\s+#.*$/, "").trim() === `[${name}]`);
  if (start >= 0) {
    const next = rest.findIndex((l, i) => i > start && /^\s*\[/.test(l));
    rest.splice(start, (next < 0 ? rest.length : next) - start);
  }
  const lines = [...head, ...rest];
  while (lines.length && !lines.at(-1)?.trim()) lines.pop();
  if (wanted) lines.push(...(lines.length ? [""] : []), `[${name}]`, ...Object.entries(wanted).map(([k, v]) => `${k} = ${JSON.stringify(v)}`));

  const expected = parse(text) as Toml;
  const path = name.split(".");
  const last = path.pop() ?? "";
  let inside = expected;
  for (const p of path) inside = (inside[p] ??= {}) as Toml;
  if (wanted) inside[last] = wanted;
  else delete inside[last];
  return checked(lines, expected);
}

function checked(lines: string[], expected: Toml): { after: string; fits: boolean } {
  const after = lines.length ? `${lines.join("\n")}\n` : "";
  try {
    return { after, fits: isDeepStrictEqual(plain(parse(after)), plain(expected)) };
  } catch {
    return { after, fits: false };
  }
}

/** Without empty tables, which say nothing. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value !== "object" || value === null || value instanceof Date) return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([k, v]) => [k, plain(v)] as const)
      .filter(([, v]) => !(typeof v === "object" && v !== null && !(v instanceof Date) && !Array.isArray(v) && Object.keys(v).length === 0)),
  );
}

/** The names in an environment file, never the values. */
export const namesIn = (env: string): string[] => [...env.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)=./gm)].map(([, name = ""]) => name);

/** In the format of ofrd-service, which writes the same file. */
export function changeEnv(env: string, values: Record<string, string>): string {
  let lines = env.replace(/\n$/, "").split("\n").filter((l, i, all) => l || i < all.length - 1);
  for (const [name, value] of Object.entries(values)) {
    if (/['\\\r\n]/.test(value)) throw new Problem(`The value for ${name} has a quote, a backslash or a line break, which the runtime's file cannot hold.`);
    lines = [...lines.filter((l) => !new RegExp(`^\\s*(export\\s+)?${name}=`).test(l)), `${name}='${value}'`];
  }
  return `${lines.join("\n")}\n`;
}
