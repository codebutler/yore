/** An invalid canonical JSON value, with its path in the input. */
export class CanonicalJsonError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(`${message} at ${path}`);
    this.name = "CanonicalJsonError";
    this.code = "CANONICAL_JSON";
  }

  readonly code: string;
}
