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
  activeEngine?: () => LinuxEngineChoice | null;
  onActivity(cb: (a: LinuxActivity) => void): () => void;
}

export function selectLinuxService(
  engine: () => LinuxEngineChoice,
  make: (choice: LinuxEngineChoice) => LinuxKernelService,
): LinuxKernelService {
  const instances = new Map<LinuxEngineChoice, LinuxKernelService>();
  function instanceFor(choice: LinuxEngineChoice) {
    let service = instances.get(choice);
    if (!service) {
      service = make(choice);
      instances.set(choice, service);
    }
    return service;
  }
  let liveChoice = engine();
  let live = instanceFor(liveChoice);
  const listeners = new Map<(a: LinuxActivity) => void, () => void>();
  function current() {
    const nextChoice = engine();
    return { choice: nextChoice, service: instanceFor(nextChoice) };
  }
  let switching:
    | {
        target: LinuxKernelService;
        targetChoice: LinuxEngineChoice;
        starting: boolean;
        ready: Promise<void>;
      }
    | undefined;
  async function run<T>(
    action: (service: LinuxKernelService) => T | Promise<T>,
    startsTarget = false,
  ) {
    const { choice: targetChoice, service: target } = current();
    if (!switching && live === target) return action(target);

    if (switching?.target !== target) {
      const previous = switching?.ready;
      const activate = async () => {
        if (live === target) return;
        await live.shutdown();
        live = target;
        liveChoice = targetChoice;
        for (const [cb, unsubscribe] of listeners) {
          unsubscribe();
          listeners.set(cb, live.onActivity(cb));
        }
      };
      const ready = (previous ?? Promise.resolve()).then(activate, activate).finally(() => {
        if (switching?.ready === ready) switching = undefined;
      });
      switching = { target, targetChoice, starting: startsTarget, ready };
    } else if (startsTarget) {
      switching.starting = true;
    }
    return switching.ready.then(() => action(target));
  }
  return {
    ensureBooted: () => run((s) => s.ensureBooted(), true),
    openConsole: (cols, rows) => run((s) => s.openConsole(cols, rows), true),
    hasFreeConsole: () => live.hasFreeConsole(),
    applicationsDir: () =>
      live.isBooted() ? live.applicationsDir() : current().service.applicationsDir(),
    launchGuestApp: (cmd) => run((s) => s.launchGuestApp(cmd), true),
    shutdown: (opts) => run((s) => s.shutdown(opts)),
    reset: (opts) => run((s) => s.reset(opts), true),
    get rollback() {
      return (
        current().service.rollback &&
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
    isBooted: () => live.isBooted(),
    isStarting: () => live.isStarting() || Boolean(switching?.starting),
    activeEngine: () =>
      live.isBooted() || live.isStarting()
        ? liveChoice
        : switching?.starting
          ? switching.targetChoice
          : null,
    onActivity(cb) {
      listeners.set(cb, live.onActivity(cb));
      return () => {
        listeners.get(cb)?.();
        listeners.delete(cb);
      };
    },
  };
}
