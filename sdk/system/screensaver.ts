// The screen saver, as a program controls it: which savers are in the pool,
// how long the desktop waits before one plays, preview, lock, and whether one
// has the screen now. The idle policy is screensaver/internal/policy.ts, the
// full-screen takeover shell/screensaver-runner.ts. Settings ▸ Screensaver is
// the panel over the same calls; Wren's Screensaver is generated from this
// file.

/**
 * The screen saver: its pool of savers, its idle wait, preview and lock.
 *
 * When the desktop has been idle for `timeoutSec`, a saver from the pool
 * plays full-screen until the user moves or types. These are the user's
 * preferences, so a program may change them without asking. `lockScreen`
 * starts one now, the way the Start menu's Lock Screen does.
 *
 * @example
 * ```wren
 * import "system/screensaver" for Screensaver
 * Screensaver.setIdleTimeout(300)
 * System.print(Screensaver.getConfig().timeoutSec) //> 300
 * System.print(Screensaver.active) //> false
 * ```
 *
 * @example
 * ```ts
 * import { savers, setIdleTimeout, setSaverEnabled } from "../../sdk/system/screensaver.ts";
 * for (const saver of savers()) setSaverEnabled(saver.id, saver.id === "starfield");
 * setIdleTimeout(60);
 * ```
 *
 * @wren-service
 */

import { screenLockHost } from "../platform/screen-lock.ts";
import { APPS, eligibleSaverIds } from "./apps.ts";
import { getConfig } from "./screensaver/internal/policy.ts";

export {
  getConfig,
  setIdleTimeout,
  setSaverEnabled,
  setSaverLocks,
  previewSaver,
  activateSaver,
  lockScreen,
  allowSaver,
} from "./screensaver/internal/policy.ts";
export type { SaverConfig } from "./screensaver/internal/policy.ts";
export { screensaverActive as active } from "./screensaver/internal/active.ts";

/** Whether locking the screen asks for a password here: where Yore is the computer's own desktop. */
export function asksForPassword(): boolean {
  return screenLockHost() !== null;
}

/** A screen saver the desktop has. */
export interface SaverInfo {
  /** Its app id (what `previewSaver` and `activateSaver` take). */
  readonly id: string;
  /** Its name. */
  readonly title: string;
  /** Whether it is in the idle pool. */
  readonly enabled: boolean;
}

/** Every screen saver the desktop has, by name, and whether each is in the pool. */
export function savers(): SaverInfo[] {
  const { enabled }: { enabled: Partial<Record<string, boolean>> } = getConfig();
  return eligibleSaverIds()
    .map((id) => ({
      id,
      title: (APPS as Record<string, { label?: string }>)[id]?.label ?? id,
      enabled: enabled[id] !== false,
    }))
    .sort((a, b) => a.title.localeCompare(b.title));
}
