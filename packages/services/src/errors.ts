/** A refusal the API turns into an HTTP status with a readable message. */
export class ServiceError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 429 | 503,
    message: string,
    readonly code = "refused",
    /** More for the client: a policy denial's findings, say. */
    readonly details?: Record<string, unknown> | undefined,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}
