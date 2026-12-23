// How the desktop's process ends, and what yore-session makes of it.

import type { DesktopEnd } from "../../../shell/platforms/linux-desktop/session-end.ts";
import type { GreeterEnd } from "../../../shell/platforms/linux-greeter/greeter.ts";

/** The exit status that says how it ended (yore-session). A fault counts
 *  against a desktop that keeps failing; a restart the user asked for does
 *  not. */
export const END_STATUS: Readonly<Record<DesktopEnd, number>> = {
  logoff: 0,
  restart: 75,
  fault: 70,
};

/** The same of the login screen, as its script reads it (yore-greeter). That
 *  a session starts is told by a file: a status can be a fault's. */
export const LOGIN_STATUS: Readonly<Record<GreeterEnd, number>> = {
  started: 0,
  again: 75,
  text: 76,
  fault: 70,
};

const ENDING_MS = 5000;

/** The login must come back whatever happens: a desktop that does not finish
 *  ending says where it stopped, and ends, as what it was ending for. */
export function watchEnding(
  end: DesktopEnd,
  where: () => string,
  exit: (status: number) => void = (status) => process.exit(status),
  after = ENDING_MS,
): void {
  setTimeout(() => {
    console.error(`[linux-desktop] did not end: ${where()}`);
    exit(END_STATUS[end]);
  }, after).unref();
}
