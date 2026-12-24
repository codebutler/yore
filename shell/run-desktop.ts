import type { HomeSeedScope } from "./system-defaults.ts";
// The desktop session every host runs once its runtime is built: log on,
// start the desktop behind the curtain, reveal it, then the steps that wait
// for a revealed desktop (UI sounds, an invite link the desktop was opened
// with). The browser (shell/main.ts) and native (scripts/native/desktop.ts)
// hosts call this; neither repeats the sequence.

import { runBootSession, revealDesktop, reportBootProgress } from "./boot-session.ts";
import { startDesktop, type DesktopBootOptions } from "./boot.ts";
import { armUiSounds } from "./ui-sounds/index.ts";
import { dispatchUrl } from "../sdk/system/urls.ts";
import type { DesktopHostPlatform } from "./platforms/yoreos.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

export interface DesktopSessionOwner extends DesktopBootOptions {
  readonly platform: DesktopHostPlatform;
  /** Release `stop` with the desktop (at once when it is already going). */
  ownShell(stop: () => void | Promise<void>): void | Promise<void>;
}

export interface RunDesktopOptions {
  readonly homeSeedScope?: HomeSeedScope;
  /** What opens at the start of a session: the Startup folder unless the host
   *  says otherwise. */
  readonly startupItems?: (onItem: (name: string) => void) => Promise<void>;
  /** Log on as this user (a native launch argument). */
  readonly user?: string;
  /** The last session logged off, so the Log On panel shows. */
  readonly loggedOut?: boolean;
  /** Stops the sequence: it returns, without failing, at the next step. */
  readonly signal?: AbortSignal;
  /** Settles once windows mounted during boot have been revealed (the
   * browser's font-ready batch). Window-open cues wait for it. */
  readonly bootRevealed?: Promise<void>;
}

export async function runDesktop(
  owner: DesktopSessionOwner,
  options: RunDesktopOptions = {},
): Promise<void> {
  const { signal } = options;
  try {
    await runBootSession({ user: options.user, loggedOut: options.loggedOut, signal });
  } catch (error) {
    // Closing the desktop during Log On is not a failed boot.
    if (signal?.aborted) return;
    throw error;
  }
  if (signal?.aborted) return;
  const desktop = await startDesktop(
    owner,
    reportBootProgress,
    options.homeSeedScope,
    options.startupItems,
  );
  await owner.ownShell(desktop.dispose);
  if (signal?.aborted) return;
  if (options.bootRevealed) await untilStopped(options.bootRevealed, signal);
  if (signal?.aborted) return;
  reportBootProgress("Ready", 1);
  await revealDesktop();
  await owner.ownShell(armUiSounds(options.bootRevealed ?? Promise.resolve()));
  const link = owner.platform.launchLink();
  // A stale or broken invite link is a graceful no-op, not a crash.
  if (link)
    dispatchUrl(link).catch((error: unknown) =>
      console.warn("[url-schemes] invite link dispatch failed:", error),
    );
}

/** `work`, or nothing once `signal` aborts (whichever comes first). */
function untilStopped(work: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return work;
  // An abandoned step may still reject; that is not a failure.
  work.catch(() => {});
  return Promise.race([
    work,
    new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else
        signal.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
    }),
  ]);
}
