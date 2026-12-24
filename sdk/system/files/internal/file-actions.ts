// File-action plugin host — the seam that lets an app contribute a
// context-menu verb for matching files WITHOUT the shell (Filer, Desktop,
// the file picker) knowing that app exists.
//
// The contract has two halves:
//   1. Declaration (pure data, eager): an app lists `fileActions` in its
//      manifest — `{ id, label, icon?, match }`, where `match` reuses the
//      `secondaryOpens` type/ext grammar (sdk/system/files/internal/file-handlers.js). Manifests
//      are loaded at boot, so the shell can offer the action before the
//      app's code is ever loaded.
//   2. Execution (lazy, on click): when the user picks the action, the
//      owning app's module is loaded via loadAppModule and its
//      `runFileAction(id, ctx)` hook runs — that's where all the app's
//      logic lives (e.g. Archiver's smart extract). ctx carries the VFS
//      entry the menu was opened on.
//
// The icon-menu (shell/file-manager/icon-menu.js) is the only consumer today; it calls
// collectFileActions to build the extra rows and runFileAction on click.
// This mirrors the file-opener's candidateAppsFor / openEntryWith split
// ("Open With ▸"), but for arbitrary verbs rather than open-handlers.

import { propertyAt } from "../../../std/record.ts";
import { APPS, loadAppModule } from "../../apps.ts";
import { reportLaunchFailure } from "../../apps/internal/launch-alert.ts";
import { startFrom } from "../../apps/internal/start-window.ts";
import type { DialogParent } from "../../dialog.ts";
import { appFileActions } from "./file-handlers.ts";

// One offered action, flattened across every contributing app. `appId`
// is the manifest key whose runFileAction hook implements `id`.
export interface FileActionItem {
  appId: string;
  id: string;
  label: string;
  icon?: string;
}

// The entry-slice a file-action reads — loose on purpose (callers pass
// desktop / Filer / picker / places-tree entries of varying shape). Only
// type + a name field drive matching; `path` is what the action operates
// on. The index signature carries whatever else the owning app needs.
export interface ActionEntry {
  type?: string;
  path?: string;
  name?: string;
  origName?: string;
  label?: unknown;
  [key: string]: unknown;
}

// Every context-menu action any installed app contributes for `entry`,
// resolved purely from manifest data (no app code loads here). Ordered by
// app-registration order, then each app's declaration order.
export function collectFileActions(entry: ActionEntry | null | undefined): FileActionItem[] {
  if (!entry) return [];
  const out: FileActionItem[] = [];
  for (const [appId, app] of Object.entries(APPS)) {
    for (const spec of appFileActions(app, entry)) {
      out.push({ appId, id: spec.id, label: spec.label, icon: spec.icon });
    }
  }
  return out;
}

// Run a contributed action — loads the owning app's module and dispatches
// through its runFileAction(id, ctx) hook. A no-op (with a warning) if the
// app doesn't implement the hook, so a stale manifest declaration can't
// throw into the menu click. `parent` is the window the menu was opened in (a
// Filer folder), which a question about the start is a sheet on.
export async function runFileAction(
  appId: string,
  actionId: string,
  entry: ActionEntry,
  parent: DialogParent = null,
): Promise<unknown> {
  let mod;
  try {
    mod = await loadAppModule(appId);
  } catch (error) {
    // The menu drops the click's promise: the app that could not start says so.
    // An app the catalog does not carry is refused, not failed (app-runtime.ts).
    const app = propertyAt(APPS, appId);
    if (app) reportLaunchFailure({ id: appId, label: app.label || appId }, error);
    throw error;
  }
  if (typeof mod.runFileAction !== "function") {
    console.warn(`[file-actions] ${appId} declares actions but has no runFileAction hook`);
    return;
  }
  return startFrom(parent, appId, () => mod.runFileAction?.(actionId, { entry }));
}
