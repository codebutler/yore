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
  applicationsDir(): string;
  launchGuestApp(cmd: string): Promise<void>;
  shutdown(opts?: { releaseLock?: boolean }): Promise<void>;
  reset(opts: { deleteHome: boolean }): Promise<void>;
  /** Select the previous installed generation; answers the one selected. */
  rollback?: () => Promise<{ generation: number }>;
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
  let switching: { target: LinuxKernelService; ready: Promise<void> } | undefined;
  async function run<T>(action: (service: LinuxKernelService) => T | Promise<T>) {
    const target = current();
    if (!switching && live === target) return action(target);

    if (switching?.target !== target) {
      const previous = switching?.ready;
      const activate = async () => {
        if (live === target) return;
        await live.shutdown();
        live = target;
        for (const [cb, unsubscribe] of listeners) {
          unsubscribe();
          listeners.set(cb, live.onActivity(cb));
        }
      };
      const ready = (previous ?? Promise.resolve()).then(activate, activate).finally(() => {
        if (switching?.ready === ready) switching = undefined;
      });
      switching = { target, ready };
    }
    return switching.ready.then(() => action(target));
  }
  return {
    ensureBooted: () => run((s) => s.ensureBooted()),
    openConsole: (cols, rows) => run((s) => s.openConsole(cols, rows)),
    hasFreeConsole: () => current().hasFreeConsole(),
    applicationsDir: () => current().applicationsDir(),
    launchGuestApp: (cmd) => run((s) => s.launchGuestApp(cmd)),
    shutdown: (opts) => run((s) => s.shutdown(opts)),
    reset: (opts) => run((s) => s.reset(opts)),
    get rollback() {
      return (
        current().rollback &&
        (() =>
          run((s) => {
            if (!s.rollback) throw new Error("This Linux engine cannot roll back");
            return s.rollback();
          }))
      );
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
