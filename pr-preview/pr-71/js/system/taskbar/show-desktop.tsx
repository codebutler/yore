// Show Desktop button + snapshot/restore logic.
//
// Exports:
//   ShowDesktop(): ElementSpec  — the button spec.
//   wireShowDesktop(el): () => void — wires click + snapshot/restore; teardown.
//
// v1 show-desktop.js logic (ENTIRELY MISSING from v2 before this file):
//   First click: snapshot the set of currently visible non-stickies windows
//   (uniqueClusterMembers), then minimize all of them.
//   Second click: restore exactly the snapshot set.
//   Stickies (app="stickies") are excluded — they live on the desktop permanently.
//   Cluster dedup: only one member per group attribute enters the snapshot
//   (restoring the lead restores the whole cluster).
import { Box } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";
import { listWindows, minimizeWindow, restoreWindow } from "/js/system/window-manager/index.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

// v1 cb-show-desktop: padding:0 8px, border-left, hover + active bg.
const SHOW_DESKTOP_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flex: "0 0 auto",
  padding: "0 8px",
  borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
  color: "rgb(var(--c-fg) / 0.85)",
  cursor: "var(--cursor-pointer)",
  userSelect: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
  "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
};

// ── Spec builder ──────────────────────────────────────────────────────────────

/** Inert spec for the Show Desktop button slot. */
export function ShowDesktop(): ElementSpec {
  return (
    <Box role="button" style={SHOW_DESKTOP_STYLE} data-show-desktop="">
      <Icon name="grid-2x2" size={16} />
    </Box>
  );
}

// ── Snapshot/restore logic ────────────────────────────────────────────────────

/**
 * Wire the Show Desktop toggle on the realized button element.
 * Returns a teardown that removes the click listener.
 *
 * Click semantics (v1 show-desktop.js):
 *   - First click: snapshot visible non-stickies windows (cluster-deduped),
 *     minimize all of them.
 *   - Second click: restore exactly the snapshot set.
 */
export function wireShowDesktop(el: HTMLElement): () => void {
  // The snapshot is null when windows are shown (or after restore); non-null
  // while windows are hidden (second click should restore).
  let snapshot: string[] | null = null;

  const onClick = (): void => {
    if (snapshot !== null) {
      // Restore: bring back exactly the snapshot set.
      const toRestore = snapshot;
      snapshot = null;
      for (const key of toRestore) restoreWindow(key);
      return;
    }

    // Snapshot: collect visible non-stickies windows, cluster-deduped.
    const visible = listWindows().filter((w) => {
      if (!w.taskbarEligible) return false;
      if (w.minimized) return false;
      // Exclude stickies — they conceptually live on the desktop.
      if (w.el.getAttribute("app") === "stickies") return false;
      return true;
    });

    // Cluster dedup: only keep one member per group (the first encountered,
    // which is the group lead — restoring it restores the whole cluster).
    const seenGroups = new Set<string>();
    const toMinimize: string[] = [];
    for (const w of visible) {
      if (w.group) {
        if (seenGroups.has(w.group)) continue;
        seenGroups.add(w.group);
      }
      toMinimize.push(w.instanceKey);
    }

    if (toMinimize.length === 0) return; // nothing to do

    snapshot = toMinimize;
    for (const key of toMinimize) minimizeWindow(key);
  };

  el.addEventListener("click", onClick);
  return (): void => el.removeEventListener("click", onClick);
}
