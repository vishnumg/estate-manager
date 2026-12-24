import type { AppEvent } from "../shared/types.ts";

/** Sends events to every open page. */
export class Hub {
  readonly #pages = new Set<(event: AppEvent) => void>();

  get pages(): number {
    return this.#pages.size;
  }

  send(event: AppEvent): void {
    for (const page of this.#pages) page(event);
  }

  listen(page: (event: AppEvent) => void): () => void {
    this.#pages.add(page);
    return () => void this.#pages.delete(page);
  }
}
