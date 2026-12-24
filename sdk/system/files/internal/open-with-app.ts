// Opening an entry with one named app: its module's openFile, and the
// "Can’t open" notice when the app is missing, cannot open files, or fails.
// The file opener (./file-opener.ts) resolves which app; this is the last
// step, apart from it so a single-app root that always opens with its own
// app (shell/platforms/macos-app/presentation.ts) carries none of the
// resolution (content sniffing, ISO mounts, Open With…).
import { propertyAt } from "../../../std/record.ts";
import { APPS, loadAppModule } from "../../apps.ts";
import { type DialogParent, alertDialog } from "../../dialog.ts";
import { reportLaunchFailure } from "../../apps/internal/launch-alert.ts";
import { startFrom } from "../../apps/internal/start-window.ts";
import { isLaunchCancellation, launchFailureReported } from "../../apps/internal/launch-failure.ts";

// The VFS-entry slice the opener reads. Deliberately loose (all optional +
// index signature) — entries arrive from stat/list, from OS-drag payloads,
// and from callers' synthetic "Open With" objects, and only a subset of
// fields is present on any given one.
export interface OpenableEntry {
  type?: string;
  path?: string | null;
  name?: string;
  origName?: string;
  label?: unknown;
  creator?: unknown;
  appId?: string;
  launchable?: boolean;
  target?: string;
  mime?: string;
  id?: string;
  [key: string]: unknown;
}

export function entryName(entry: OpenableEntry) {
  const label: unknown = entry.label || entry.name || entry.path || "this file";
  return String(label);
}

// Sheets onto the window the open was requested from when there is one (a Filer
// folder); an intent from the desktop, a URL or a droplet has no owning window
// and degrades to a centered screen modal.
export function showOpenError(message: string, entry: OpenableEntry, parent: DialogParent = null) {
  void sayOpenError(message, entry, parent);
}

/** Settles once the notice is gone. */
async function sayOpenError(message: string, entry: OpenableEntry, parent: DialogParent) {
  console.warn("[file-opener]", message, entry);
  try {
    await alertDialog(message, { parent, title: "Can’t open" });
  } catch (error) {
    // A notice still open when the session ends rejects; that is not news.
    console.warn("[file-opener] notice closed:", error);
  }
}

/** Opens `entry` with the app `appId` (its module's openFile); says so when
 *  that app is missing, opens no files, or could not open this one. `refused`
 *  is given the end of the notice about the last. */
export async function openWithApp(
  appId: string,
  entry: OpenableEntry,
  parent: DialogParent = null,
  refused?: (answered: Promise<void>) => void,
) {
  const app = propertyAt(APPS, appId);
  if (!app) {
    showOpenError(`Can’t open “${entryName(entry)}” — “${appId}” is not installed.`, entry, parent);
    return;
  }
  let mod;
  try {
    mod = await loadAppModule(appId);
  } catch (error) {
    // The app itself could not start: the launch alert says which and why.
    reportLaunchFailure({ id: appId, label: app.label || appId }, error);
    return;
  }
  if (typeof mod.openFile !== "function") {
    showOpenError(
      `Can’t open “${entryName(entry)}” — “${app.label || appId}” doesn’t open files.`,
      entry,
      parent,
    );
    return;
  }
  try {
    return await startFrom(parent, appId, () => mod.openFile?.(entry));
  } catch (error) {
    // The app could not open it (unreadable, or a document its editor cannot
    // show here): say so like the two refusals above, rather than letting the
    // rejection reach the crash screen. A cancelled install is the user's own
    // choice, not a failure.
    // A launch the app made itself that failed was shown already.
    if (isLaunchCancellation(error) || launchFailureReported(error)) return;
    const reason = error instanceof Error ? error.message : String(error);
    const answered = sayOpenError(`Can’t open “${entryName(entry)}” — ${reason}`, entry, parent);
    refused?.(answered);
  }
  return undefined;
}
