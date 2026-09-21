// Tab routing trace — who claims a Tab press, and what the kernel did with it.
//
//   localStorage["yore.focus.tabDebug"] = "1"   // then press Tab
//
// Every layer the key crosses logs one `[focus-tab]` line in order, so a
// "Tab does nothing in the editor" report is answered by reading the log
// rather than by guessing which layer ate it:
//
//   broker   — the window-capture kernel route: focused widget, its kind,
//              the declared Tab ownership, and the branch taken.
//   traverse — shared focus traversal actually executed (stop list + target).
//   dom      — the renderer's bubble-phase listener, with defaultPrevented.
//   cm       — CodeMirror's own contentDOM handler (i.e. the key survived
//              capture and reached the editor at all).
//
// Kept in tree on purpose: this is the instrument that distinguishes
// "never fired" from "fired and was overridden".

import { readPersistentValue } from "./renderer/persistent-storage.ts";

const FLAG = "yore.focus.tabDebug";

export function tabRoutingDebugEnabled(): boolean {
  return readPersistentValue(FLAG) === "1";
}

/** Log one routing step. Callers gate on the key being Tab/Escape first so
 *  the storage read never runs on ordinary typing. */
export function tabDbg(stage: string, detail: Record<string, unknown>): void {
  if (!tabRoutingDebugEnabled()) return;
  console.log(`[focus-tab] ${stage} ${JSON.stringify(detail)}`);
}
