// Stickies — desktop-layer floating sticky notes, each a cb-window with
// `sticky` + `noTaskButton` so it sits in the band between the wallpaper
// and normal windows. Multi-window instanceKey app: one VFS record per
// note under /Home/Library/Stickies/, one cb-window per record. This file
// is DOM-free (the no-DOM gate) — every DOM-owning piece (mounting,
// geometry persistence, the color/pin/rename/delete menu, dual-adopted
// chrome CSS, dir-watch reconciliation, the tray) lives in dom-host.js;
// the body widgets (banner + textarea) live in view.ts.

import { quitApp } from "../../app-registry.js";
import { createStickiesRuntime, createSticky as createStickyRecord } from "./dom-host.js";

// Custom create() override consumed by the registry's `creates:` entry
// (manifest.js). `_parentPath` is unused — every sticky always lands in
// STICKIES_DIR regardless of where the menu was invoked.
export async function createSticky(
  _parentPath: string | null,
  extras: Record<string, unknown> = {},
): Promise<string> {
  return createStickyRecord(extras);
}

export function create() {
  return createStickiesRuntime(quitApp);
}
