// Show Desktop button — snapshot/restore toggle for the taskbar.
//
// Click semantics (v1 show-desktop.js):
//   First click: snapshot visible non-stickies windows (cluster-deduped to one
//   member per group), minimize all of them.
//   Second click: restore exactly the snapshot set.
//
// 0 DOM ops — uses pc-os/apps window-control surface + reactive signal for the
// active/inactive visual state.
import { Box } from "pc-ui";
import { Icon } from "pc-ui";
import {
  windows,
  onWindowsChange,
  minimizeWindow,
  restoreWindow,
} from "pc-os/apps";
import { showDesktopRecipe } from "./taskbar-recipe.ts";

/**
 * Show Desktop button spec. Click toggles minimize-all / restore-snapshot
 * (v1 show-desktop.js: snapshots the visible set, restores exactly it).
 */
export function ShowDesktop() {
  const style = showDesktopRecipe();

  // Snapshot: null = windows visible; string[] = keys to restore.
  // Held in a closure — v1 has no visual state on the button, so it drives no
  // attribute or signal.
  let snapshot: string[] | null = null;

  // Clear the snapshot if any snapshotted window disappears (user closed it).
  // This prevents trying to restore a window that no longer exists.
  onWindowsChange(() => {
    if (snapshot === null) return;
    const current = new Set(windows().map((w) => w.instanceKey));
    const stillExists = snapshot.some((k) => current.has(k));
    if (!stillExists) snapshot = null;
  });

  const onClick = () => {
    if (snapshot !== null) {
      // Restore: bring back exactly the snapshot.
      const toRestore = snapshot;
      snapshot = null;
      for (const key of toRestore) restoreWindow(key);
      return;
    }

    // Snapshot: collect visible non-stickies windows, cluster-deduped.
    const visible = windows().filter((w) => {
      if (!w.taskbarEligible) return false;
      if (w.minimized) return false;
      return true;
    });

    // Cluster dedup: only keep one member per group (the first encountered).
    const seenGroups = new Set<string>();
    const toMinimize: string[] = [];
    for (const w of visible) {
      if (w.group) {
        if (seenGroups.has(w.group)) continue;
        seenGroups.add(w.group);
      }
      toMinimize.push(w.instanceKey);
    }

    if (toMinimize.length === 0) return;

    snapshot = toMinimize;
    for (const key of toMinimize) minimizeWindow(key);
  };

  return (
    <Box
      role="button"
      style={style}
      data-show-desktop=""
      aria-label="Show desktop"
      data-tooltip="Show desktop"
      onClick={onClick}
    >
      <Icon name="grid-2x2" size={16} />
    </Box>
  );
}
