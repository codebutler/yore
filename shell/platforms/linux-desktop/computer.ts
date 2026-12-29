// The computer under the desktop: what logind lets it do, and the programs
// that stand against that, which the user is asked about and logind is told of.
import type { ComputerAction, SessionHost } from "../../../sdk/platform/session.ts";
import {
  actOnComputer,
  blockersOf,
  computerActions,
  isAtTheScreen,
  wantsPassword,
  type Blocker,
} from "../../../sdk/platform/native/linux/computer-power.ts";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import type { SessionEnd } from "./session-end.ts";

export interface ComputerOptions {
  /** The system bus. */
  bus(): Promise<DBusConnection>;
  /** Asks the user whether to go on in spite of `blockers`, and with a
   *  password the system will want. */
  ask(
    action: ComputerAction,
    blockers: readonly Blocker[],
    calledOff?: AbortSignal,
  ): Promise<boolean>;
}

export interface Computer {
  /** What it can do and the user may; nothing until logind has said so. */
  offered(): readonly ComputerAction[];
  /** Asks about what stands against `action`: false to leave it, "despite" to
   *  go on all the same, true when nothing does. */
  cleared(action: ComputerAction, calledOff?: AbortSignal): Promise<boolean | "despite">;
  act(action: ComputerAction, despite: boolean): Promise<void>;
  /** Keeps it from falling asleep until released, for a program that says so
   *  another way than to logind. */
  keepFromSleep(blocker: Blocker): () => void;
  /** Goes to sleep at once and asks nobody anything: the screen is locked.
   *  Rejects with what stands against it. */
  sleepNow(): Promise<void>;
  /** Goes to sleep by itself, unless a program stands against it. */
  doze(): Promise<void>;
}

export function createComputer(options: ComputerOptions): Computer {
  let offered: readonly ComputerAction[] = [];
  options
    .bus()
    .then(computerActions)
    .then(
      (can) => {
        offered = can;
      },
      (error: unknown) => {
        console.warn("[linux-desktop] the computer cannot be turned off from here:", String(error));
      },
    );
  const kept = new Set<Blocker>();

  const blockers = async (action: ComputerAction): Promise<Blocker[]> => {
    const found = await blockersOf(await options.bus(), action);
    const all = [...found, ...(action === "sleep" ? kept : [])];
    return [...new Map(all.map((each) => [`${each.who}\n${each.why}`, each])).values()];
  };
  const act: Computer["act"] = async (action, despite) => {
    await actOnComputer(await options.bus(), action, { despite });
  };
  return {
    offered: () => offered,
    async cleared(action, calledOff) {
      const against = await blockers(action);
      // Asleep, nothing has closed by the time the password is asked for.
      const locked = action !== "sleep" && (await wantsPassword(await options.bus(), action));
      if (!against.length && !locked) return true;
      if (!(await options.ask(action, against, calledOff))) return false;
      return against.length ? "despite" : true;
    },
    act,
    keepFromSleep(blocker) {
      const own = { ...blocker };
      kept.add(own);
      return () => {
        kept.delete(own);
      };
    },
    async sleepNow() {
      const [against] = await blockers("sleep");
      if (against)
        throw new Error(
          `${against.who || "A program"} is keeping the computer awake${against.why ? `: “${against.why}”` : "."}`,
        );
      await actOnComputer(await options.bus(), "sleep", { alone: true });
    },
    async doze() {
      const bus = await options.bus();
      if ((await blockers("sleep")).length || !(await isAtTheScreen(bus))) return;
      await actOnComputer(bus, "sleep", { alone: true });
    },
  };
}

const FAILED: Readonly<Record<ComputerAction, string>> = {
  shutdown: "Couldn't shut down.",
  reboot: "Couldn't restart.",
  sleep: "Couldn't go to sleep.",
};

/** The computer as the Start menu and the Log Off panel have it. `tell` says
 *  what went wrong: logind refuses, or nobody gave the password it wanted. */
export function computerHost(
  computer: Computer,
  session: Pick<SessionEnd, "ask">,
  tell: (message: string) => void,
): NonNullable<SessionHost["computer"]> {
  return {
    offered: () => computer.offered(),
    async act(action) {
      try {
        if (action !== "sleep") {
          await session.ask(action);
          return;
        }
        const cleared = await computer.cleared(action);
        if (cleared) await computer.act(action, cleared === "despite");
      } catch (error) {
        console.warn(`[linux-desktop] ${action}:`, String(error));
        tell(`${FAILED[action]} ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}
