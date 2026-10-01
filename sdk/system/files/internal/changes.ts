// The VFS's change listeners: the plumbing under the public watch()
// (sdk/system/files.ts). Every mutation calls notifyChange; a backend whose
// contents change on their own (netFS's peer roster, a host folder
// mount) calls invalidate. Changes are mirrored to the desktop's other tabs
// over a BroadcastChannel.
//
// Under internal/: not public API, and never read by the Wren binding
// generator (.claude/rules/wren.md § One public API).

import { createVfsBroadcast, type VfsBroadcastChannel } from "./broadcast.ts";
import { invalidateFileSystem } from "./files-binding.ts";
import type { FileChange } from "../../files.ts";

// Bivariance hack: listeners annotated with narrower event shapes at their
// own call sites must stay assignable.
type Listener = { fire(change: FileChange): unknown }["fire"];

const listeners = new Set<{ prefix: string; fn: Listener }>();
let broadcast: ReturnType<typeof createVfsBroadcast> | null = null;

/** Browser filesystem composition owns cross-tab transport. Importing change
 * policy never creates a host resource; instance VFSes own their own transport. */
export function installChangeBroadcast(channel: VfsBroadcastChannel | null): () => void {
  if (broadcast) {
    channel?.close();
    throw new Error("VFS change broadcast is already installed");
  }
  const owner = createVfsBroadcast(channel, (event) => notifyChange(event.path, event, true));
  broadcast = owner;
  return () => {
    if (broadcast !== owner) return;
    broadcast = null;
    owner.dispose();
  };
}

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
  const owner = broadcast;
  for (const l of listeners) {
    if (path.startsWith(l.prefix)) {
      try {
        l.fn({ path, ...extra });
      } catch (e) {
        console.error("[vfs] listener:", e);
      }
    }
  }
  if (!remoteTab) owner?.post({ path, ...extra });
}

/** A backend's own change (a peer's listing, a host folder): tell
 *  listeners path changed. */
export function invalidate(path: string, extra: Omit<FileChange, "path"> = {}): void {
  invalidateFileSystem(path, extra);
}
