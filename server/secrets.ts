import type { Project, SecretFor, SecretRow, SecretsView } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import type { Ofr } from "./ofr.ts";

/** What ofrd says about the values it keeps, and about what each factory reads. Never a value. */
export type Kept = { name: string; project?: string; factory?: string; setAt: string };
export type Need = {
  name: string;
  set: boolean;
  source?: "project" | "factory" | "everyone" | "environment" | "infisical";
  role?: "declared" | "harnessLogin" | "cloneToken" | "registryCredential";
  error?: string;
};

const scope = (f: SecretFor) => (f.kind === "everything" ? "" : f.kind === "factory" ? `1${f.factory}` : `2${f.repo}`);

/** Where a missing value belongs: a factory's own secret to it alone, a login and the GitHub token to all. */
export const placeFor = (name: string, role: Need["role"], factory: string): SecretFor =>
  role === "harnessLogin" || role === "cloneToken" || name === "GITHUB_TOKEN" ? { kind: "everything" } : { kind: "factory", factory };

/** A row for each value, and for each name that a factory reads and has no value set here. */
export function toRows(kept: Kept[], needs: Map<string, Need[]>, projects: readonly Project[]): SecretRow[] {
  const factories = [...needs.keys()];
  const readers = (name: string) => factories.filter((f) => needs.get(f)?.some((n) => n.name === name));
  const rows: SecretRow[] = kept.map((k) => {
    const project = projects.find((p) => p.repo?.toLowerCase() === k.project);
    return {
      name: k.name,
      for: k.factory ? { kind: "factory", factory: k.factory } : k.project ? { kind: "project", repo: project?.repo ?? k.project } : { kind: "everything" },
      usedBy: readers(k.name).filter((f) => !k.factory || f === k.factory),
      state: "set",
    };
  });
  const add = (name: string, factory: string, state: SecretRow["state"], more: { for?: SecretFor; error?: string } = {}) => {
    const place = more.for ?? { kind: "everything" };
    const known = rows.find((r) => r.name === name && r.state === state && r.state !== "set" && scope(r.for) === scope(place));
    if (known) known.usedBy.push(factory);
    else rows.push({ name, for: place, usedBy: [factory], state, ...(more.error && { error: more.error }) });
  };
  for (const [factory, all] of needs) {
    const signedIn = all.some((n) => n.role === "harnessLogin" && n.set);
    let asked = false;
    for (const n of all) {
      if (n.error) add(n.name, factory, "unreadable", { error: n.error });
      else if (n.source === "environment" || n.source === "infisical") add(n.name, factory, n.source);
      else if (!n.set && n.role === "harnessLogin") {
        // Any one login is enough, so only the first is asked for.
        if (!signedIn && !asked) add(n.name, factory, "missing");
        asked = true;
      } else if (!n.set) add(n.name, factory, "missing", { for: placeFor(n.name, n.role, factory) });
    }
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name) || scope(a.for).localeCompare(scope(b.for)));
}

export async function readSecrets(ofr: Ofr, factories: string[], projects: readonly Project[]): Promise<SecretsView> {
  const [kept, ...needs] = await Promise.all([
    ofr.get<Kept[]>("/secrets").catch(tooOld),
    ...factories.map(async (f): Promise<[string, Need[]]> => [f, await ofr.get<Need[]>(`/factories/${encodeURIComponent(f)}/secrets`)]),
  ]);
  return { rows: toRows(kept, new Map(needs), projects) };
}

/** ofrd keeps the value. It is not logged, and not kept here. */
export const setSecret = (ofr: Ofr, name: string, to: SecretFor, value: string) => ofr.put(pathOf(name, to), { value }).catch(tooOld);
export const removeSecret = (ofr: Ofr, name: string, to: SecretFor) => ofr.delete(pathOf(name, to)).catch(tooOld);

function pathOf(name: string, to: SecretFor): string {
  const query = to.kind === "factory" ? `?factory=${encodeURIComponent(to.factory)}` : to.kind === "project" ? `?project=${encodeURIComponent(to.repo)}` : "";
  return `/secrets/${encodeURIComponent(name)}${query}`;
}

/** An ofrd that does not know the address answers without words of its own. */
function tooOld(error: unknown): never {
  if (error instanceof Problem && (error.status === 405 || (error.status === 404 && error.message.startsWith("Open Factory Runtime answered"))))
    throw new Problem("This version of Open Factory Runtime cannot keep secrets. Update it with ./install.sh.", 409);
  throw error;
}
