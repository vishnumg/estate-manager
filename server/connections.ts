import type { ConnectionsView, InfisicalSettings, LangfuseSettings } from "../shared/types.ts";
import { Problem } from "./errors.ts";
import type { Ofr } from "./ofr.ts";
import { type Toml, withSettings, withTable } from "./ofrd-files.ts";
import { run as runProgram } from "./run.ts";
import type { Runtime } from "./runtime.ts";

const LISTENS = "127.0.0.1:8088";
const INFISICAL = ["INFISICAL_UNIVERSAL_AUTH_CLIENT_ID", "INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET"] as const;
const LANGFUSE = "LANGFUSE_SECRET_KEY";

type System = { ingressListen?: string; ingressUrl?: string; ingressLocalOnly: boolean };
type Slack = {
  secrets: { name: string; set: boolean }[];
  urlCheckedAt?: string;
  lastEventAt?: string;
  lastRefusal?: { at: string; reason: string };
  listeners: { factory: string; channels?: string[] }[];
};
type Linear = Pick<Slack, "secrets" | "lastEventAt" | "lastRefusal"> & { listeners: { factory: string; labels?: string[] }[] };

/** The services that ofrd and this app work with, as far as this computer knows them. */
export class Connections {
  readonly #ofr: Ofr;
  readonly #runtime: Pick<Runtime, "files" | "change">;
  readonly #run: typeof runProgram;
  constructor(ofr: Ofr, runtime: Pick<Runtime, "files" | "change">, run: typeof runProgram = runProgram) {
    this.#ofr = ofr;
    this.#runtime = runtime;
    this.#run = run;
  }

  async view(): Promise<ConnectionsView> {
    const [files, system, slack, linear, gh] = await Promise.all([
      this.#runtime.files(),
      this.#ofr.get<System>("/system").catch(() => null),
      this.#ofr.get<Slack>("/slack").catch(() => null),
      this.#ofr.get<Linear>("/linear").catch(() => null),
      this.#run("gh", ["api", "user", "--jq", ".login"]),
    ]);
    const settings = files?.settings ?? {};
    const text = (from: Toml, name: string) => (typeof from[name] === "string" ? from[name] : "");
    const infisical = (settings.secrets as Toml | undefined)?.infisical as Toml | undefined;
    const langfuse = settings.langfuse as Toml | undefined;
    const address = files ? text(settings, "ingress_url") : (system?.ingressUrl ?? "");
    const user = gh.out.trim();
    return {
      canChange: files !== null,
      ...(gh.code === 0 && user && { github: user }),
      ...(slack && {
        slack: {
          missing: slack.secrets.filter((s) => !s.set).map((s) => s.name),
          ...(slack.urlCheckedAt && { checkedAt: slack.urlCheckedAt }),
          ...(slack.lastEventAt && { eventAt: slack.lastEventAt }),
          ...(slack.lastRefusal && { refused: slack.lastRefusal }),
          listeners: slack.listeners.map((l) => ({ factory: l.factory, channels: l.channels ?? [] })),
        },
      }),
      ...(linear && {
        linear: {
          missing: linear.secrets.filter((s) => !s.set).map((s) => s.name),
          ...(linear.lastEventAt && { eventAt: linear.lastEventAt }),
          ...(linear.lastRefusal && { refused: linear.lastRefusal }),
          listeners: linear.listeners.map((l) => ({ factory: l.factory, labels: l.labels ?? [] })),
        },
      }),
      ...(address && { address }),
      isAddressInUse: Boolean(address) && system?.ingressUrl === address && !system.ingressLocalOnly,
      listens: `http://${text(settings, "ingress_listen") || system?.ingressListen || LISTENS}`,
      ...(infisical && {
        infisical: { url: text(infisical, "url"), projectId: text(infisical, "project_id"), environment: text(infisical, "environment"), path: text(infisical, "path") },
      }),
      ...(langfuse && { langfuse: { url: text(langfuse, "url"), projectId: text(langfuse, "project_id") } }),
    };
  }

  async setAddress(address: string | null, own: string[]): Promise<void> {
    if (address === null) return this.#runtime.change((t) => withSettings(t, { ingress_url: null, ingress_listen: null }));
    const url = URL.canParse(address) ? new URL(address) : null;
    if (url?.protocol !== "https:" || url.pathname !== "/" || url.search || url.username) throw new Problem("Give the address alone, such as https://hooks.example.com.");
    if (own.includes(url.host)) throw new Problem("This address opens the app itself. Events need an address of their own.");
    const files = await this.#runtime.files();
    const listen = files?.settings.ingress_listen;
    return this.#runtime.change((t) => withSettings(t, { ingress_url: url.origin, ingress_listen: typeof listen === "string" ? listen : LISTENS }));
  }

  async setInfisical(wanted: (InfisicalSettings & { clientId?: string; clientSecret?: string }) | null): Promise<void> {
    if (!wanted) return this.#runtime.change((t) => withTable(t, "secrets.infisical", null));
    const secrets = given([
      [INFISICAL[0], wanted.clientId],
      [INFISICAL[1], wanted.clientSecret],
    ]);
    await this.#needs([...INFISICAL], secrets);
    await this.#runtime.change(
      (t) =>
        withTable(t, "secrets.infisical", {
          ...(wanted.url && { url: wanted.url }),
          project_id: wanted.projectId,
          environment: wanted.environment,
          ...(wanted.path && { path: wanted.path }),
        }),
      secrets,
    );
  }

  async setLangfuse(wanted: (LangfuseSettings & { secretKey?: string }) | null): Promise<void> {
    if (!wanted) return this.#runtime.change((t) => withTable(t, "langfuse", null));
    const secrets = given([[LANGFUSE, wanted.secretKey]]);
    await this.#needs([LANGFUSE], secrets);
    await this.#runtime.change((t) => withTable(t, "langfuse", { url: wanted.url, project_id: wanted.projectId }), secrets);
  }

  /** ofrd does not start when one of these is missing, so it is not turned on without them. */
  async #needs(names: string[], secrets: Record<string, string>): Promise<void> {
    const there = (await this.#runtime.files())?.names ?? [];
    if (names.some((n) => !secrets[n] && !there.includes(n))) throw new Problem("Fill in the keys too. The runtime does not start without them.");
  }
}

const given = (all: [string, string | undefined][]): Record<string, string> => Object.fromEntries(all.filter((x): x is [string, string] => Boolean(x[1])));
