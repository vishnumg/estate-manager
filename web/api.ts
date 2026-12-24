import { useEffect, useSyncExternalStore } from "react";
import type { AppEvent, AppState } from "../shared/types.ts";

/** The server said no. Some refusals come with a command or a page that helps. */
export class Refused extends Error {
  readonly trouble: { command?: string; link?: string };
  constructor(message: string, trouble: { command?: string; link?: string } = {}) {
    super(message);
    this.trouble = trouble;
  }
}

export async function call<T = void>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error("Estate Manager does not answer. Is it still running?");
  }
  if (!response.ok) {
    const text = await response.text();
    let message = text;
    let trouble = {};
    try {
      ({ error: message, ...trouble } = JSON.parse(text));
    } catch {
      // Already plain text.
    }
    throw new Refused(message, trouble);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

type Live = { state: AppState | null; online: boolean; /** Goes up each time the connection is made again. */ connections: number };
let live: Live = { state: null, online: true, connections: 0 };
const watchers = new Set<() => void>();
const listeners = new Set<(event: AppEvent) => void>();

function set(next: Partial<Live>) {
  live = { ...live, ...next };
  for (const w of watchers) w();
}

export function connect(): void {
  const source = new EventSource("/api/events");
  source.onopen = () => set({ online: true, connections: live.connections + 1 });
  source.onmessage = (m) => {
    const event = JSON.parse(m.data) as AppEvent;
    if (event.type === "state") set({ state: event.state });
    for (const l of listeners) l(event);
  };
  source.onerror = () => {
    set({ online: false });
    // The browser tries again by itself, except after a refusal.
    if (source.readyState === EventSource.CLOSED) setTimeout(connect, 2_000);
  };
}

export const useLive = (): Live =>
  useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => watchers.delete(w);
    },
    () => live,
  );

export function useEvents(listener: (event: AppEvent) => void, deps: unknown[]): void {
  useEffect(() => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, deps);
}

/** Tells the server that a thread or workstream, as it is at `updatedAt`, was looked at. */
export function useSeen(id: string, updatedAt: string | undefined): void {
  useEffect(() => {
    if (!updatedAt) return;
    const tell = () => {
      if (document.hidden || (live.state?.seen[id] ?? "") >= updatedAt) return;
      void call("/seen", { id }).catch(() => {});
    };
    tell();
    document.addEventListener("visibilitychange", tell);
    return () => document.removeEventListener("visibilitychange", tell);
  }, [id, updatedAt]);
}
