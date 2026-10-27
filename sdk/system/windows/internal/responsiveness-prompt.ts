/** Owns one unsolicited recovery question across async creation and teardown. */
export class ResponsivenessPrompt {
  #controller: AbortController | null = null;
  constructor(
    readonly hooks: {
      title(): string;
      app(): string | null;
      visible(): boolean;
      show(
        message: string,
        title: string,
        buttons: readonly string[],
        signal: AbortSignal,
      ): Promise<string | null>;
      quit(app: string): Promise<unknown>;
      wait(): void;
    },
  ) {}
  async offer(): Promise<void> {
    if (this.#controller || !this.hooks.visible()) return;
    const controller = new AbortController();
    this.#controller = controller;
    const app = this.hooks.app();
    const title = this.hooks.title();
    try {
      const answer = await this.hooks.show(
        `“${title}”${app ? ` (${app})` : ""} is not responding. Keep waiting${app ? " or quit the app and all its windows" : ""}?`,
        `${title} — Not Responding`,
        app ? ["Wait", "Quit App"] : ["Wait"],
        controller.signal,
      );
      if (controller.signal.aborted) return;
      this.#controller = null;
      if (answer === "Quit App" && app) await this.hooks.quit(app);
      else this.hooks.wait();
    } finally {
      if (this.#controller === controller) this.#controller = null;
    }
  }
  cancel(): void {
    this.#controller?.abort();
    this.#controller = null;
  }
}
