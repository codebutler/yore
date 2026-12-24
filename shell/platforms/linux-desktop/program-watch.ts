// What the desktop says of a program from its start to its end: that it is
// starting, until its first window is there, and that it ended by itself.
import type { DesktopEntry } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import type { AppLaunch } from "../../../sdk/system/apps/internal/launching.ts";

/** A program that shows no window by now has none to show, or says so itself. */
const LAUNCH_MS = 15_000;

export interface ProgramExit {
  readonly code: number | null;
  readonly signal: string | null;
}

/** The signals the kernel or the program itself ends a broken one with. */
const FAULTS = new Set(["SIGSEGV", "SIGABRT", "SIGBUS", "SIGILL", "SIGFPE", "SIGTRAP", "SIGSYS"]);

/** Why a program that ended did not end well, or null when it did, or when
 *  someone ended it (`SIGTERM`, `SIGKILL`). Only Yore's own are held to their
 *  exit code: others use one to say many things. */
export function crashOf(
  exit: ProgramExit,
  { own, outOfMemory }: { readonly own: boolean; readonly outOfMemory: boolean },
): string | null {
  if (exit.signal === "SIGKILL" && outOfMemory)
    return "The computer ran out of memory, and the system closed it.";
  if (exit.signal !== null && FAULTS.has(exit.signal))
    return `It stopped because of an error (${exit.signal}).`;
  if (own && exit.code) return `It stopped because of an error (exit code ${String(exit.code)}).`;
  return null;
}

/** How many programs the kernel has ended for want of memory (`/proc/vmstat`). */
export function outOfMemoryKills(vmstat: string): number {
  return Number(/^oom_kill (\d+)$/m.exec(vmstat)?.[1] ?? 0);
}

export interface ProgramWatchOptions {
  begin(launch: AppLaunch): () => void;
  /** `/proc/vmstat`'s text. */
  vmstat(): string;
  /** Tells the user, who may start it again. */
  crashed(entry: DesktopEntry, why: string, again: () => void): void;
  /** Whether the session is ending, and its programs with it. */
  ending(): boolean;
}

export interface ProgramWatch {
  /** A program that will show a window was asked to start. The answer ends
   *  that by itself: it could not start. */
  starting(launch: AppLaunch): () => void;
  /** The first start still waiting for its window: of program `id`, or, when
   *  that is null, the only one there is. */
  waiting(id: string | null): (AppLaunch & { readonly at: number }) | null;
  /** A window of program `id` opened: its first start still waiting ends. */
  opened(id: string): void;
  ended(
    entry: DesktopEntry,
    id: string,
    exit: ProgramExit,
    how: { readonly own: boolean; readonly again: () => void },
  ): void;
  dispose(): void;
}

export function createProgramWatch(options: ProgramWatchOptions): ProgramWatch {
  const launches = new Set<AppLaunch & { readonly at: number; readonly end: () => void }>();
  let killed = outOfMemoryKills(options.vmstat());
  const endOf = (id: string) => {
    for (const each of launches) if (each.id === id) each.end();
  };
  return {
    starting(launch) {
      const done = options.begin(launch);
      const timer = setTimeout(() => {
        own.end();
      }, LAUNCH_MS);
      const own = {
        id: launch.id,
        label: launch.label,
        at: performance.now(),
        end: () => {
          clearTimeout(timer);
          launches.delete(own);
          done();
        },
      };
      launches.add(own);
      return own.end;
    },
    waiting(id) {
      const all = [...launches];
      if (id !== null) return all.find((each) => each.id === id) ?? null;
      return all.length === 1 ? (all[0] ?? null) : null;
    },
    // Each start shows a window of its own: this is the first one's.
    opened(id) {
      [...launches].find((each) => each.id === id)?.end();
    },
    ended(entry, id, exit, { own, again }) {
      // One already running took what it was given, and this one left.
      endOf(id);
      const now = outOfMemoryKills(options.vmstat());
      const outOfMemory = now > killed;
      killed = now;
      if (options.ending()) return;
      const why = crashOf(exit, { own, outOfMemory });
      if (why) options.crashed(entry, why, again);
    },
    dispose() {
      for (const each of launches) each.end();
    },
  };
}
