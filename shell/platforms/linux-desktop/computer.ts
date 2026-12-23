// The computer under the desktop: what logind lets it do, and the programs
// that stand against that, which the user is asked about and logind is told of.
import type { ComputerAction, SessionHost } from "../../../sdk/platform/session.ts";
import {
  actOnComputer,
  blockersOf,
  computerActions,
  isAtTheScreen,
  type Blocker,
} from "../../../sdk/platform/native/linux/computer-power.ts";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import type { SessionEnd } from "./session-end.ts";

export interface ComputerOptions {
  /** The system bus. */
  bus(): Promise<DBusConnection>;
  /** Asks the user whether to go on in spite of `blockers`. */
  ask(action: ComputerAction, blockers: readonly Blocker[]): Promise<boolean>;
}

export interface Computer {
  /** What it can do and the user may; nothing until logind has said so. */
  offered(): readonly ComputerAction[];
  /** Asks about what stands against `action`: false to leave it, "despite" to
   *  go on all the same, true when nothing does. */
  cleared(action: ComputerAction): Promise<boolean | "despite">;
  act(action: ComputerAction, despite: boolean): Promise<void>;
  /** Keeps it from falling asleep until released, for a program that says so
   *  another way than to logind. */
  keepFromSleep(blocker: Blocker): () => void;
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

  const blockers = async (action: ComputerAction) => [
    ...(await blockersOf(await options.bus(), action)),
    ...(action === "sleep" ? kept : []),
  ];
  const act: Computer["act"] = async (action, despite) => {
    await actOnComputer(await options.bus(), action, { despite });
  };
  return {
    offered: () => offered,
    async cleared(action) {
      const against = await blockers(action);
      if (!against.length) return true;
      return (await options.ask(action, against)) ? "despite" : false;
    },
    act,
    keepFromSleep(blocker) {
      const own = { ...blocker };
      kept.add(own);
      return () => {
        kept.delete(own);
      };
    },
    async doze() {
      const bus = await options.bus();
      if ((await blockers("sleep")).length || !(await isAtTheScreen(bus))) return;
      await actOnComputer(bus, "sleep", { alone: true });
    },
  };
}

const FAILED: Readonly<Record<ComputerAction, string>> = {
  shutdown: "The computer was not shut down.",
  reboot: "The computer was not restarted.",
  sleep: "The computer does not sleep.",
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
