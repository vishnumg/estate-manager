import type { ContentfulStatusCode } from "hono/utils/http-status";

/** A failure whose message is written for the person using the app. */
export class Problem extends Error {
  readonly status: ContentfulStatusCode;
  constructor(message: string, status: ContentfulStatusCode = 400) {
    super(message);
    this.status = status;
  }
}
