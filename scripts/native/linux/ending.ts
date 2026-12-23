// How the desktop's process ends, and what yore-session makes of it.

/** Why the desktop ended. */
export type DesktopEnd = "logoff" | "restart";

/** The exit status that says so (yore-session). */
export const END_STATUS: Readonly<Record<DesktopEnd, number>> = { logoff: 0, restart: 75 };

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
