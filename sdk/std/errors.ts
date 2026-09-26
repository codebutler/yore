/** An application error carrying a stable machine-readable code. */
export class YoreError<Code extends string = string> extends Error {
  readonly code: Code;

  constructor(message: string, code: Code, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }

  override toString(): string {
    return `${this.name} [${this.code}]: ${this.message}`;
  }
}
