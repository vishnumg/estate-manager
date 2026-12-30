import { type IncomingMessage, request } from "node:http";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { Problem } from "./errors.ts";

/** What the app reads of ofrd's answers. ofr's docs and `ofr-types` describe them in full. */
export type Question = {
  id: string;
  run: string;
  kind: "gate" | "decision" | "reply" | "retry" | "limit";
  stage: string;
  gate?: string;
  prompt: string;
  outputs?: string;
  note?: string;
  answers?: string[];
  limit?: { on: "task" | "month"; limitUsd: number; spentUsd: number };
  proposal?: { plan: string; tasks: number; approve: string; limitUsd?: number };
  openedAt: string;
  answer?: string;
};
export type Run = {
  id: string;
  parent?: string;
  worker: string;
  state: "QUEUED" | "INPROGRESS" | "BLOCKED" | "SUCCEEDED" | "FAILED" | "ERROR" | "CANCELLED";
  reason?: string;
  createdAt: string;
  finishedAt?: string;
  result?: string;
  costUsd?: number;
  stage?: string;
  scorer?: string;
};
export type Task = {
  id: string;
  factory: string;
  prompt: string;
  state: Run["state"];
  createdAt: string;
  finishedAt?: string;
  runs: Run[];
  stage?: string;
  stageDisplay?: string;
  questions?: Question[];
  trigger?: { automation: string; provider?: string; schedule?: string };
  target?: { stage?: string; worker?: string };
  trial?: unknown;
  /** Of a factory that is not added. Its name can be that of one that is. */
  try?: boolean;
  labels?: Record<string, string>;
  repos?: { owner: string; name: string }[];
  costUsd?: number;
  limitUsd?: number;
  deliverables?: Deliverable[];
};
export type Deliverable = {
  id: string;
  run: string;
  title: string;
  file?: { name: string; mediaType: string; sizeBytes: number };
  url?: string;
  deliveredAt: string;
};
export type FactoryView = { name: string; path: string; description?: string; workers: string[]; commit?: string; github?: GitHubFactory };
export type GitHubFactory = {
  repo: string;
  folder?: string;
  branch: string;
  newCommit?: string;
  problem?: { commit?: string; message: string; diagnostics?: string[] };
};
export type Edge = { stage: string; when?: string };
export type Stage = {
  worker?: string;
  execution?: string;
  displayName?: string;
  gates?: Record<string, { prompt?: string }>;
  to?: string | Edge | Edge[];
};
export type Config = {
  manifest: {
    blueprint?: { worker?: string; start?: Stage; stages?: Record<string, Stage> };
    repositories?: { owner: string; name: string }[];
    networkPolicy?: NetworkPolicy | null;
  };
  resolved: {
    stages?: Record<string, { stage?: { execution?: string } }>;
    workers?: Record<string, ResolvedWorker>;
    scorers?: Record<string, ResolvedWorker>;
  };
};
export type NetworkPolicy = { allowedHosts?: string[]; deniedHosts?: string[] };
export type ResolvedWorker = {
  workerRole?: string;
  harness: { type: string; model?: string; auth?: { source?: string; secretName?: string } };
  runner?: { name?: string; platform?: { linux?: { registryCredentialSecretName?: string } } };
  secrets?: string[];
  skills?: { name: string }[];
};
export type Activity = { seq: number; time: string; task: string; run?: string; kind: string } & Record<string, unknown>;

/** Where ofrd listens when nothing else is configured, as `ofr` itself works it out. */
export function defaultSocket(env: NodeJS.ProcessEnv = process.env): string {
  if (env.OFR_SOCKET) return env.OFR_SOCKET;
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, "ofr", "ofrd.sock");
  return join(tmpdir(), `ofr-${env.USER ?? userInfo().username}`, "ofrd.sock");
}

/** ofrd's API on its Unix socket. */
export class Ofr {
  readonly #socket: string;
  constructor(socket: string = defaultSocket()) {
    this.#socket = socket;
  }

  get<T>(path: string): Promise<T> {
    return this.#call("GET", path);
  }
  post<T>(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<T> {
    return this.#call("POST", path, body, headers);
  }
  put<T>(path: string, body: unknown): Promise<T> {
    return this.#call("PUT", path, body);
  }
  patch<T>(path: string, body: unknown): Promise<T> {
    return this.#call("PATCH", path, body);
  }
  delete<T>(path: string): Promise<T> {
    return this.#call("DELETE", path);
  }

  /** A file's bytes. Ends early when `signal` says so. */
  async bytes(path: string, signal: AbortSignal): Promise<IncomingMessage> {
    const response = await this.#open("GET", path, undefined, {}, signal);
    if (response.statusCode !== 200) throw await problem(response);
    return response;
  }

  /** A task's activity from its start, and then as it happens. Ends when ofrd goes away. */
  async *activity(task: string, signal: AbortSignal): AsyncGenerator<Activity> {
    const response = await this.#open("GET", `/activity?task=${encodeURIComponent(task)}`, undefined, {}, signal);
    if (response.statusCode !== 200) throw await problem(response);
    response.setEncoding("utf8");
    let rest = "";
    for await (const chunk of response) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) if (line.startsWith("data:")) yield JSON.parse(line.slice(5));
    }
  }

  async #call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const response = await this.#open(method, path, body, headers, AbortSignal.timeout(30_000));
    if ((response.statusCode ?? 500) >= 300) throw await problem(response);
    const text = await textOf(response);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  #open(method: string, path: string, body: unknown, headers: Record<string, string>, signal: AbortSignal): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          socketPath: this.#socket,
          method,
          path: `/v1${path}`,
          signal,
          headers: { host: "ofr", ...(body !== undefined && { "content-type": "application/json" }), ...headers },
        },
        resolve,
      );
      req.on("error", (e: NodeJS.ErrnoException) =>
        reject(
          ["ENOENT", "ECONNREFUSED", "ECONNRESET", "EACCES"].includes(e.code ?? "")
            ? new Problem("Open Factory Runtime is not running.", 503)
            : e,
        ),
      );
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
}

/** For addresses that an older ofrd does not know: it answers those without words of its own. */
export function tooOld(error: unknown): never {
  if (error instanceof Problem && (error.status === 405 || (error.status === 404 && error.message.startsWith("Open Factory Runtime answered"))))
    throw new Problem("The Open Factory Runtime that is running is older than this app. Run ./install.sh in the estate-manager folder, which updates and restarts it.", 409);
  throw error;
}

async function textOf(response: IncomingMessage): Promise<string> {
  response.setEncoding("utf8");
  let text = "";
  for await (const chunk of response) text += chunk;
  return text;
}

async function problem(response: IncomingMessage): Promise<Problem> {
  const text = await textOf(response);
  let message = text;
  try {
    const body = JSON.parse(text) as { error: string; diagnostics?: string[] };
    message = [body.error, ...(body.diagnostics ?? [])].join("\n");
  } catch {
    // Not from ofrd's own handlers.
  }
  return new Problem(message || `Open Factory Runtime answered ${response.statusCode}.`, (response.statusCode ?? 502) as ContentfulStatusCode);
}
