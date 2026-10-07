export let richTextFailure: (reason: unknown) => RichTextFailure;

/** An editor operation's failure, with a readable message and its original rejection. */
export class RichTextFailure {
  static {
    richTextFailure = (reason) => new RichTextFailure(reason);
  }

  private constructor(private readonly reason: unknown) {}

  /** The failure's message for display. */
  get message(): string {
    return this.reason instanceof Error
      ? this.reason.message
      : typeof this.reason === "string"
        ? this.reason
        : "Rich-text editing failed";
  }

  /** Throw the exact original rejection, including non-Error values. */
  raise(): void {
    throw this.reason;
  }
}
