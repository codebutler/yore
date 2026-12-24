// How a session ends: Log Off, Restart, and turning the computer off, which
// ask every program to close first, and an end nobody can be asked about (the
// login manager's, a fault of the desktop's), which still gives them a moment.
// Programs lose the display with the desktop, so all of it is before the
// desktop itself starts to end.
import type { SavingProgram } from "../../../sdk/platform/native/linux/still-saving.ts";
import { signal, type ReadSignal } from "../../../sdk/std/signal.ts";

/** What the user ends the session for: "restart" is the desktop alone,
 *  "shutdown" and "reboot" the computer. */
export type EndPurpose = "logoff" | "restart" | "shutdown" | "reboot";
/** How the desktop ends: for the user, or on a fault of its own, after which
 *  it is started again. */
export type DesktopEnd = "logoff" | "restart" | "fault";

export type ComputerPurpose = Extract<EndPurpose, "shutdown" | "reboot">;

const isComputers = (purpose: EndPurpose): purpose is ComputerPurpose =>
  purpose === "shutdown" || purpose === "reboot";

/** A window that is open, and whose. */
export interface OpenWindow {
  readonly id: number;
  readonly pid: number;
  /** The program, as the user knows it. */
  readonly label: string;
  /** It is one of Yore's apps, which quits when it is told to end, asking to
   *  save as it does. */
  readonly own: boolean;
  /** It belongs to another of the program's windows. */
  readonly child: boolean;
}

export interface SessionEndOptions {
  windows(): readonly OpenWindow[];
  /** The programs that are still saving a file, with a window or without. */
  saving(): readonly SavingProgram[];
  /** Asks a window to close, as its close button does. */
  close(id: number): void;
  /** Tells one of Yore's apps to quit. */
  quit(pid: number): void;
  isRunning(pid: number): boolean;
  /** Ends what still runs, windows or none, and waits a moment for it. */
  stopPrograms(): Promise<void>;
  /** Asks the user whether to go on without `programs`, until `calledOff`. */
  ask(
    purpose: EndPurpose,
    programs: ReadSignal<readonly string[]>,
    calledOff: AbortSignal,
  ): Promise<boolean>;
  /** Turning the computer off or starting it again, which other programs may
   *  stand against (an update that is being installed). */
  readonly computer: {
    /** Asks the user about what stands against it: false to leave it, "despite"
     *  to go on all the same, true when nothing does. */
    cleared(purpose: ComputerPurpose, calledOff: AbortSignal): Promise<boolean | "despite">;
    /** Begins it; the session is ended by then or soon after. */
    turnOff(purpose: ComputerPurpose, despite: boolean): Promise<void>;
  };
  /** Ends the desktop. */
  end(how: DesktopEnd): void;
  /** How long programs have before the user is asked about them. */
  readonly graceMs?: number;
  readonly lookMs?: number;
}

export interface SessionEnd {
  /** Ends the session for the user, once every program has closed or the user
   *  does without it. Also returns when they would rather stay. */
  ask(purpose: EndPurpose): Promise<void>;
  /** Ends it now, whatever the user is being asked. */
  now(how: DesktopEnd): Promise<void>;
  /** Whether programs are being closed: one that ends then did not crash. */
  ending(): boolean;
}

const GRACE_MS = 3000;
const LOOK_MS = 100;

export function createSessionEnd(options: SessionEndOptions): SessionEnd {
  const { graceMs = GRACE_MS, lookMs = LOOK_MS } = options;
  let asking: {
    readonly purpose: EndPurpose;
    readonly done: Promise<void>;
    readonly calledOff: AbortController;
  } | null = null;
  let closing = false;
  let over: Promise<void> | null = null;

  const finish = (how: DesktopEnd) =>
    (over ??= options
      .stopPrograms()
      .catch((error: unknown) => {
        console.warn("[session] programs may still run:", String(error));
      })
      .then(() => {
        options.end(how);
      }));

  /** Resolves true once every program closed, or the user goes on without
   *  those that did not. */
  const closeAll = async (purpose: EndPurpose, calledOff: AbortSignal): Promise<boolean> => {
    closing = true;
    const quitting = new Set<number>();
    for (const { id, pid, own, child } of options.windows())
      if (own) quitting.add(pid);
      // Closing a dialog would answer it, not close the program.
      else if (!child) options.close(id);
    // (A service is not told: the session may stay after all.)
    for (const { pid, isApp } of options.saving()) if (isApp) quitting.add(pid);
    for (const pid of quitting) options.quit(pid);

    /** The programs still open, by name. */
    const open = signal<readonly string[]>([]);
    const closed = new AbortController();
    let answer = null as boolean | null;
    const late = performance.now() + graceMs;
    let asked = false;
    try {
      while (answer === null && !calledOff.aborted) {
        const now = options.windows();
        const saving = options.saving();
        const isOpen = now.length > 0 || saving.length > 0;
        // One of Yore's may still be writing after its last window.
        if (!isOpen && ![...quitting].some((pid) => options.isRunning(pid))) return true;
        const saves = new Set(saving.map(({ label }) => label));
        const names = [
          ...new Set(now.map(({ label }) => label).filter((label) => !saves.has(label))),
          ...saving.map(({ label, file }) => `${label}: still saving ${file}`),
        ];
        if (names.join("\n") !== open.get().join("\n")) open.set(names);
        if (!asked && isOpen && performance.now() >= late) {
          asked = true;
          options.ask(purpose, open, AbortSignal.any([closed.signal, calledOff])).then(
            (go) => {
              answer = go;
            },
            (error: unknown) => {
              console.warn("[session] it could not be asked:", String(error));
              answer = false;
            },
          );
        }
        // One that has no window left and saves nothing has nothing to ask the user.
        if (!isOpen && performance.now() >= late) return true;
        await new Promise((resolve) => setTimeout(resolve, lookMs));
      }
      return answer === true;
    } finally {
      closed.abort();
      closing = false;
    }
  };

  const leave = async (purpose: EndPurpose, calledOff: AbortSignal): Promise<DesktopEnd | null> => {
    if (!isComputers(purpose)) return (await closeAll(purpose, calledOff)) ? purpose : null;
    // Before anything closes: the user may rather wait for it.
    const cleared = await options.computer.cleared(purpose, calledOff);
    if (!cleared || calledOff.aborted || !(await closeAll(purpose, calledOff))) return null;
    // While the desktop is there: the system may want a password, and what
    // it refuses the user is told. It gives the session a moment to end.
    await options.computer.turnOff(purpose, cleared === "despite");
    return "logoff";
  };

  /** The last one said while another was still being called off. */
  let wanted: EndPurpose | null = null;
  const ask = (purpose: EndPurpose): Promise<void> => {
    if (over) return over;
    if (asking) {
      if (asking.purpose === purpose && !asking.calledOff.signal.aborted) return asking.done;
      // What the user says last is what they want.
      asking.calledOff.abort();
      wanted = purpose;
      const again = () => (wanted === purpose ? ask(purpose) : undefined);
      return asking.done.then(again, again);
    }
    const calledOff = new AbortController();
    const done = leave(purpose, calledOff.signal)
      .finally(() => {
        asking = null;
      })
      .then((how) => over ?? (how ? finish(how) : undefined));
    asking = { purpose, done, calledOff };
    return done;
  };

  return {
    ask,
    now(how) {
      asking?.calledOff.abort();
      return finish(how);
    },
    ending: () => closing || over !== null,
  };
}
