// What yore-netd does when the user came or went: it ends and is started again
// as the other one that it is then. What others have of the user's goes before
// anything else is waited for, and a step that hangs does not keep the rest.
import type { Presence } from "../../../sdk/platform/native/linux/user-presence.ts";

/** An end of its own may take this long, as `TimeoutStopSec` has it: systemd
 *  bounds only an end that it asked for. */
const LONGEST_END_MS = 15_000;

/** What others have of the user's, each ended by its own call. */
export interface Given {
  /** The folders, for Windows and the like. */
  readonly networkShares: () => void;
  /** The same ones, on YoreNet. */
  readonly neighborShares: () => void;
  readonly screen: () => Promise<void>;
  readonly shells: () => void;
}

export function startAgain(
  now: Presence,
  options: {
    readonly given: Given;
    /** Lets everything else end, in its own order. */
    readonly end: () => void;
    /** Ends the process as it is. */
    readonly exit: () => void;
    readonly longest?: number;
  },
): void {
  const { given, end, exit, longest = LONGEST_END_MS } = options;
  setTimeout(exit, longest);
  const take = async (step: () => unknown) => {
    try {
      await step();
    } catch (error) {
      console.warn("[yore-netd] ending:", error);
    }
  };
  if (now !== "here") {
    const { networkShares, neighborShares, screen, shells } = given;
    for (const step of [networkShares, neighborShares, screen, shells]) void take(step);
  }
  end();
}
