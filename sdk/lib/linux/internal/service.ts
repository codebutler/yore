import type { LinuxEngineChoice } from "./mode.ts";

export type LinuxActivity = {
  tool: string;
  loaded: number;
  total: number;
  phase: "download" | "preparing";
} | null;

export interface ShellSessionLike {
  write(b: Uint8Array | string): void;
  onData(cb: (b: Uint8Array) => void): () => void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

export interface LinuxKernelService {
  ensureBooted(): Promise<void>;
  openConsole(cols?: number, rows?: number): Promise<ShellSessionLike>;
  hasFreeConsole(): boolean;
  launchGuestApp(cmd: string): void;
  shutdown(opts?: { releaseLock?: boolean }): Promise<void>;
  reset(opts: { deleteHome: boolean }): Promise<void>;
  rollback?: () => Promise<void>;
  flushCachedDiskOnPageHide(): void;
  isBooted(): boolean;
  isStarting(): boolean;
  onActivity(cb: (a: LinuxActivity) => void): () => void;
}

export function selectLinuxService(
  engine: () => LinuxEngineChoice,
  make: (choice: LinuxEngineChoice) => LinuxKernelService,
): LinuxKernelService {
  let choice = engine();
  let selected = make(choice);
  let live = selected;
  const listeners = new Map<(a: LinuxActivity) => void, () => void>();
  function current() {
    const next = engine();
    if (next !== choice) {
      selected = make(next);
      choice = next;
    }
    return selected;
  }
  let pending = Promise.resolve();
  function run<T>(action: (service: LinuxKernelService) => T | Promise<T>) {
    const target = current();
    const result = pending.then(async () => {
      if (live !== target) {
        await live.shutdown();
        live = target;
        for (const [cb, unsubscribe] of listeners) {
          unsubscribe();
          listeners.set(cb, live.onActivity(cb));
        }
      }
      return action(target);
    });
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  return {
    ensureBooted: () => run((s) => s.ensureBooted()),
    openConsole: (cols, rows) => run((s) => s.openConsole(cols, rows)),
    hasFreeConsole: () => current().hasFreeConsole(),
    // Engines may return a launch promise so the desktop can report asynchronous errors.
    // oxlint-disable-next-line typescript/no-misused-promises
    launchGuestApp: (cmd) =>
      run((s) => (s.launchGuestApp as (cmd: string) => void | Promise<void>).call(s, cmd)),
    shutdown: (opts) => run((s) => s.shutdown(opts)),
    reset: (opts) => run((s) => s.reset(opts)),
    get rollback() {
      return current().rollback && (() => run((s) => s.rollback?.()));
    },
    flushCachedDiskOnPageHide() {
      live.flushCachedDiskOnPageHide();
    },
    isBooted: () => current().isBooted(),
    isStarting: () => current().isStarting(),
    onActivity(cb) {
      listeners.set(cb, live.onActivity(cb));
      return () => {
        listeners.get(cb)?.();
        listeners.delete(cb);
      };
    },
  };
}
