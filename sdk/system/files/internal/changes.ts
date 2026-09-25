// The VFS's change listeners: the plumbing under the public watch()
// (sdk/system/files.ts). Every mutation calls notifyChange; a backend whose
// contents change on their own (netFS's peer roster, a host folder
// mount) calls invalidate. Changes are mirrored to the desktop's other tabs
// over a BroadcastChannel.
//
// Under internal/: not public API, and never read by the Wren binding
// generator (.claude/rules/wren.md § One public API).

import { createVfsBroadcast } from "./broadcast.ts";
import type { FileChange } from "../../files.ts";

// Bivariance hack: listeners annotated with narrower event shapes at their
// own call sites must stay assignable.
type Listener = { fire(change: FileChange): unknown }["fire"];

const listeners = new Set<{ prefix: string; fn: Listener }>();
const postBroadcast = createVfsBroadcast(
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("yore-vfs"),
  (event) => notifyChange(event.path, event, true),
);

/** Calls fn with every change under prefix; returns its removal. */
export function addChangeListener(prefix: string, fn: Listener): () => void {
  const entry = { prefix, fn };
  listeners.add(entry);
  return () => void listeners.delete(entry);
}

/** Tells listeners path changed. `extra` says how (a move's from/to, a
 *  removal); a change from another tab is not broadcast again. */
export function notifyChange(
  path: string,
  extra: Omit<FileChange, "path"> = {},
  remoteTab = false,
): void {
  for (const l of listeners) {
    if (path.startsWith(l.prefix)) {
      try {
        l.fn({ path, ...extra });
      } catch (e) {
        console.error("[vfs] listener:", e);
      }
    }
  }
  if (!remoteTab) postBroadcast({ path, ...extra });
}

/** A backend's own change (a peer's listing, a host folder): tell
 *  listeners path changed. */
export function invalidate(path: string, extra: Omit<FileChange, "path"> = {}): void {
  notifyChange(path, extra);
}
