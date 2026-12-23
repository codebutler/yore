// How the desktop's process ends, and what yore-session makes of it.

import type { DesktopEnd } from "../../../shell/platforms/linux-desktop/session-end.ts";

/** The exit status that says how it ended (yore-session). A fault counts
 *  against a desktop that keeps failing; a restart the user asked for does
 *  not. */
export const END_STATUS: Readonly<Record<DesktopEnd, number>> = {
  logoff: 0,
  restart: 75,
  fault: 70,
};

/** How a login screen ends that has started no session, as its script reads it
 *  (yore-greeter): to be started again with another keyboard, or because the
 *  user wants a login in text. */
export const LOGIN_STATUS = { again: 75, text: 76 } as const;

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
