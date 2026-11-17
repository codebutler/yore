// Cross-tab exclusive resource locks via the Web Locks API.
//
// IndexedDB (and therefore the VFS) is shared across every tab of the same
// origin with no built-in writer fencing — two tabs that mutate the same
// path last-write-wins, which is catastrophic for long-lived mutable
// resources like a Machines VM disk overlay. This module is the shared seam
// for claiming exclusive ownership of a named resource for as long as the
// holder needs it (typically "until power-off / window close").
//
// Naming convention: `yore.<domain>.<id>` (e.g. `yore.machines.vm:<uuid>`).
// Keep names stable — the lock identity IS the coordination key across tabs.
//
// Behavior:
//   - `acquireResourceLock(name)` with the default `{ ifAvailable: true }`
//     returns a held {@link ResourceLock} immediately, or `null` if another
//     tab/context already holds it (never waits).
//   - `lock.release()` drops the claim; idempotent. The browser also drops
//     the lock automatically if the tab dies, so a crashed holder can't
//     wedge the resource forever. Release is signalled synchronously but the
//     LockManager only frees the name once its callback settles — await the
//     promise `release()` returns (or `lock.whenReleased`) before
//     re-acquiring in the same turn (tests).
//   - When `navigator.locks` is missing (ancient browsers / bun tests with
//     no injection), acquisition succeeds with a no-op lock — same posture
//     as "no fencing" today, rather than hard-failing every consumer.
//
// Tests inject a fake LockManager via `opts.locks` (see
// {@link createMemoryLockManager}).

/** Held claim on a named resource. Call {@link ResourceLock.release} when done. */
export type ResourceLock = {
  readonly name: string;
  /** True until {@link ResourceLock.release} is called. */
  readonly held: boolean;
  /**
   * Drop the claim. Idempotent; safe to call more than once.
   * Returns a promise that settles when the LockManager has actually freed
   * the name. Callers that need to re-acquire in the same turn should await
   * it; fire-and-forget on window-close paths is fine.
   */
  release(): Promise<void>;
  /** Same promise {@link ResourceLock.release} returns — for waiters that didn't call it. */
  readonly whenReleased: Promise<void>;
};

/** Minimal LockManager surface we need (matches `navigator.locks`). */
export type LockManagerLike = {
  request(
    name: string,
    options: { ifAvailable?: boolean; mode?: "exclusive" | "shared" },
    callback: (lock: { name: string } | null) => Promise<unknown>,
  ): Promise<unknown>;
};

export type AcquireResourceLockOptions = {
  /**
   * If true (default), return `null` immediately when the lock is held
   * elsewhere. If false, wait until it becomes available.
   */
  ifAvailable?: boolean;
  /** Inject a LockManager (tests). Defaults to `navigator.locks`. */
  locks?: LockManagerLike;
};

function defaultLockManager(): LockManagerLike | null {
  const locks = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator?.locks;
  return locks ?? null;
}

/**
 * True when a real (or injected) LockManager is available.
 * Without one, {@link acquireResourceLock} still returns a no-op lock so
 * callers don't have to special-case ancient environments.
 */
export function resourceLocksSupported(locks?: LockManagerLike): boolean {
  return !!(locks ?? defaultLockManager());
}

/**
 * Claim exclusive ownership of `name` across tabs of this origin.
 *
 * @returns a held {@link ResourceLock}, or `null` when `ifAvailable` is set
 *   (default) and another holder already owns the name.
 */
export async function acquireResourceLock(
  name: string,
  opts: AcquireResourceLockOptions = {},
): Promise<ResourceLock | null> {
  if (!name) throw new Error("acquireResourceLock: name is required");
  const ifAvailable = opts.ifAvailable !== false;
  const locks = opts.locks ?? defaultLockManager();

  // No Web Locks → no-op success (fail open). Same-tab consumers still have
  // their own guards; cross-tab fencing simply isn't available here.
  if (!locks) {
    let held = true;
    let releaseGate: (() => void) | null = null;
    const whenReleased = new Promise<void>((r) => {
      releaseGate = r;
    });
    return {
      name,
      get held() {
        return held;
      },
      whenReleased,
      async release() {
        if (!held) return whenReleased;
        held = false;
        releaseGate?.();
        return whenReleased;
      },
    };
  }

  return new Promise<ResourceLock | null>((resolve, reject) => {
    let settled = false;
    let held = false;
    let releaseGate: (() => void) | null = null;
    const stayHeld = new Promise<void>((r) => {
      releaseGate = r;
    });

    // whenReleased settles when request() finishes — after the manager has
    // dropped the name from its held set (see createMemoryLockManager /
    // the real Web Locks implementation).
    let whenReleasedResolve!: () => void;
    const whenReleased = new Promise<void>((r) => {
      whenReleasedResolve = r;
    });

    const lockHandle: ResourceLock = {
      name,
      get held() {
        return held;
      },
      whenReleased,
      async release() {
        if (held) {
          held = false;
          releaseGate?.();
        }
        return whenReleased;
      },
    };

    // The lock is held for the lifetime of `callback`'s returned promise.
    // Resolve our outer promise with the handle as soon as the callback
    // runs with a non-null lock, then keep that promise pending until
    // release() opens the gate (or the tab dies and the browser drops it).
    const requestDone = locks.request(name, { mode: "exclusive", ifAvailable }, async (lock) => {
      if (!lock) {
        if (!settled) {
          settled = true;
          resolve(null);
        }
        return;
      }
      held = true;
      if (!settled) {
        settled = true;
        resolve(lockHandle);
      }
      await stayHeld;
    });

    void requestDone.then(
      () => {
        whenReleasedResolve();
      },
      (err: unknown) => {
        whenReleasedResolve();
        if (!settled) {
          settled = true;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
    );
  });
}

/**
 * In-memory LockManager for bun tests (and any non-browser harness).
 * Mirrors the Web Locks exclusive + `ifAvailable` semantics we rely on —
 * not a full polyfill (no shared mode, no steal, no query).
 */
export function createMemoryLockManager(): LockManagerLike {
  type Waiter = {
    proceed: (ok: boolean) => void;
  };
  const held = new Set<string>();
  const waiters = new Map<string, Waiter[]>();

  function enqueue(name: string, waiter: Waiter): void {
    const q = waiters.get(name) || [];
    q.push(waiter);
    waiters.set(name, q);
  }

  function wakeNext(name: string): void {
    const q = waiters.get(name);
    if (!q || q.length === 0) {
      waiters.delete(name);
      return;
    }
    const next = q.shift();
    if (!q.length) waiters.delete(name);
    next?.proceed(true);
  }

  return {
    request(name, options, callback) {
      const ifAvailable = !!options.ifAvailable;

      const run = async (got: boolean): Promise<unknown> => {
        if (!got) return callback(null);
        held.add(name);
        try {
          return await callback({ name });
        } finally {
          held.delete(name);
          wakeNext(name);
        }
      };

      if (!held.has(name)) return run(true);
      if (ifAvailable) return Promise.resolve(callback(null));
      return new Promise((resolve, reject) => {
        enqueue(name, {
          proceed: (ok) => {
            run(ok).then(resolve, reject);
          },
        });
      });
    },
  };
}
