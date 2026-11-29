/** Host-local invitation tokens expire and disappear when serving stops. */
export class RemoteDesktopInvites {
  readonly #tokens = new Map<string, number>();

  issue(now = Date.now()): string {
    for (const [token, expires] of this.#tokens) if (expires <= now) this.#tokens.delete(token);
    while (this.#tokens.size >= 64) {
      const oldest = this.#tokens.keys().next();
      if (oldest.done) break;
      this.#tokens.delete(oldest.value);
    }
    const token = crypto.randomUUID().replaceAll("-", "");
    this.#tokens.set(token, now + 10 * 60_000);
    return token;
  }

  valid(token: string, now = Date.now()): boolean {
    const expires = this.#tokens.get(token);
    if (expires === undefined) return false;
    if (expires > now) return true;
    this.#tokens.delete(token);
    return false;
  }

  clear(): void {
    this.#tokens.clear();
  }
}
