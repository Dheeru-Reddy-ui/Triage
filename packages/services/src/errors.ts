/** A refusal the API turns into an HTTP status with a readable message. */
export class ServiceError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 429,
    message: string,
    readonly code = "refused",
  ) {
    super(message);
    this.name = "ServiceError";
  }
}
