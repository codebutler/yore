// In-flight boot token for off-thread emulator hosts (DOSBox / ScummVM / TIC-80).
//
// Those engines publish `instance` / `engineHandle` only AFTER `await ready`.
// `shutdownEngine()` that returns early when those are null leaves the worker
// running; when "ready" arrives it publishes a stale instance and focuses a
// canvas the window already disposed. The host-driver smoke then attributes
// that pageerror to whichever app is next on the shared page (Filer in CI,
// a local program) — see PR #979's stack: `dosbox/engine.ts` → `Canvas.focus`.
//
// One gate per engine module. `begin()` when a boot starts; `cancel()` from
// shutdown (always, not only when an instance exists); after every await,
// drop the attempt if it is no longer current.

export class BootCancelledError extends Error {
  readonly cancelled = true;

  constructor(engine: string) {
    super(`${engine}: boot cancelled`);
    this.name = "BootCancelledError";
  }
}

export type BootAttempt = {
  readonly id: number;
  readonly engine: string;
  /** Reject the handshake / stop leftover work for this attempt. */
  abort: (() => void) | null;
};

export type BootGate = {
  begin(): BootAttempt;
  isCurrent(token: BootAttempt): boolean;
  cancel(): void;
  throwIfCancelled(token: BootAttempt): void;
};

export function createBootGate(engine: string): BootGate {
  let current = 0;
  let attempt: BootAttempt | null = null;

  return {
    begin(): BootAttempt {
      const prev = attempt;
      current += 1;
      attempt = { id: current, engine, abort: null };
      // A failed boot can clear `bootPromise` without shutdown. Starting
      // again must abort the leftover worker / subscriptions, not orphan them.
      prev?.abort?.();
      return attempt;
    },

    isCurrent(token: BootAttempt): boolean {
      return token.id === current;
    },

    cancel(): void {
      current += 1;
      const live = attempt;
      attempt = null;
      live?.abort?.();
    },

    throwIfCancelled(token: BootAttempt): void {
      if (token.id !== current) throw new BootCancelledError(engine);
    },
  };
}

export function isBootCancelled(err: unknown): boolean {
  return (
    err instanceof BootCancelledError || (err instanceof Error && err.name === "BootCancelledError")
  );
}
