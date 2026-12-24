import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { type News, news } from "../shared/news.ts";
import type { AppState } from "../shared/types.ts";
import type { SavedDevice, Store } from "./store.ts";

type Keys = { publicKey: string; privateKey: string };
export type Send = (to: NonNullable<SavedDevice["push"]>, text: string, keys: Keys) => Promise<unknown>;

/** The browser's maker carries it, and cannot read it. */
const send: Send = (to, text, { publicKey, privateKey }) =>
  sendNotification(to, text, {
    vapidDetails: { subject: "https://github.com/vishnumg/estate-manager", publicKey, privateKey },
    // Of no use hours later, when the question was answered long ago.
    TTL: 4 * 3600,
    urgency: "high",
    timeout: 15_000,
  });

/** Tells the person's phone what needs them, also while the app is closed there. */
export class Push {
  readonly #store: Store;
  readonly #state: () => AppState;
  readonly #keys: Keys;
  readonly #send: Send;
  readonly #waitMs: number;
  readonly #waits = new Set<NodeJS.Timeout>();
  #known: Set<string> | null = null;
  #hadWork = false;

  constructor(store: Store, dir: string, state: () => AppState, options: { send?: Send; waitMs?: number } = {}) {
    this.#store = store;
    this.#state = state;
    this.#send = options.send ?? send;
    this.#waitMs = options.waitMs ?? 8_000;
    const file = join(dir, "push.json");
    if (!existsSync(file)) writeFileSync(file, JSON.stringify(generateVAPIDKeys()), { mode: 0o600 });
    this.#keys = JSON.parse(readFileSync(file, "utf8"));
  }

  get key(): string {
    return this.#keys.publicKey;
  }

  /** Called whenever something changed. */
  look(state: AppState): void {
    const now = news(state);
    // When ofrd answers for the first time, all its work appears at once, and is not new.
    const first = !this.#hadWork && state.ofr === "up";
    if (first) this.#hadWork = true;
    const before = this.#known;
    this.#known = new Set([...(before ?? []), ...now.keys()]);
    if (!before) return;
    for (const [id, item] of now) if (!before.has(id) && !(first && item.kind !== "turn")) this.#soon(id, item);
  }

  /** Waits a moment: what is answered or read at the computer meanwhile needs no alert. */
  #soon(id: string, item: News): void {
    if (!this.#store.data.devices.some((d) => d.push)) return;
    const timer = setTimeout(() => {
      this.#waits.delete(timer);
      const read = item.kind !== "asks" && (this.#store.data.seen[item.of] ?? "") >= item.at;
      if (!read && news(this.#state()).has(id)) void this.tell(item, id);
    }, this.#waitMs);
    timer.unref();
    this.#waits.add(timer);
  }

  async tell(item: Pick<News, "title" | "body" | "to">, id: string, only?: string): Promise<void> {
    const text = JSON.stringify({ title: item.title.slice(0, 200), body: item.body.slice(0, 200), to: item.to, id });
    await Promise.all(
      this.#store.data.devices.map(async (device) => {
        if (!device.push || (only && device.id !== only)) return;
        const { endpoint } = device.push;
        await this.#send(device.push, text, this.#keys).catch((e: { statusCode?: number; message?: string }) => {
          // The browser forgot its permission, so it cannot be told any more.
          if (e.statusCode === 404 || e.statusCode === 410)
            this.#store.update((d) => {
              for (const x of d.devices) if (x.push?.endpoint === endpoint) delete x.push;
            });
          else console.error(`An alert could not be sent to ${device.name}: ${e.message}`);
          if (only) throw e;
        });
      }),
    );
  }

  close(): void {
    for (const timer of this.#waits) clearTimeout(timer);
  }
}
