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

// Key-route trace — every key, not just Tab.
//
//   localStorage["yore.focus.keyDebug"] = "1"   // then press any key
//
// Logs one `[focus-key] <route>` line each time a physical key enters an
// input-routing scope: `broker` for the environment's window-capture handler
// (with the focused widget `owner`, the `lead` window frame that hears keys
// when nothing is focused, and `stale` when a focus or lead change since the
// keydown dropped the key), `direct` for a renderer's own tree listener. One
// press should produce ONE line per phase; two lines for the same keydown is
// a double-routed key. `handled: false` with no owner and no lead is a key
// nobody was listening for.
// Callers check the flag before building detail objects, so disabled tracing
// only costs a storage read per key.

const KEY_FLAG = "yore.focus.keyDebug";

export function keyDebugEnabled(): boolean {
  return readPersistentValue(KEY_FLAG) === "1";
}

export function keyDbg(route: string, detail: Record<string, unknown>): void {
  if (!keyDebugEnabled()) return;
  console.log(`[focus-key] ${route} ${JSON.stringify(detail)}`);
}

/** Trace held defaults across the toolkit and Wren bindings. */
export function keyHoldDbg(stage: string, detail: Record<string, unknown>): void {
  if (readPersistentValue("yore.focus.keyHoldDebug") !== "1") return;
  console.log(`[focus-key-hold] ${stage} ${JSON.stringify(detail)}`);
}

// Focus-owner trace — who holds the keyboard focus, in shared policy and in
// each renderer tree.
//
//   localStorage["yore.focus.ownerDebug"] = "1"
//
// `[focus-owner] shared` is the environment's one confirmed owner changing
// (FocusScope, the value a caret and the Edit commands follow); `tree` is a
// renderer tree's own focused widget changing; `press` is a primary pointer
// press and the widgets under it. A caret that blinks in a window the user
// left shows as a press elsewhere with no `shared` line after it.

export function ownerDebugEnabled(): boolean {
  return readPersistentValue("yore.focus.ownerDebug") === "1";
}

export function ownerDbg(stage: string, detail: Record<string, unknown>): void {
  if (!ownerDebugEnabled()) return;
  console.log(`[focus-owner] ${stage} ${JSON.stringify(detail)}`);
}
