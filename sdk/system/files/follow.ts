// followById(vfs, id, callbacks) — the editor-app contract for staying
// attached to a file across renames/moves/deletes.
//
// Apps that open a writable file resolve its inode at open time,
// then track it via this helper. Whenever the file's path changes
// (rename, move, parent-folder rename), `onPath(newPath)` fires;
// when the file is removed entirely, `onGone()` fires.
//
//   followById(vfs, id, {
//     onPath(newPath),   // fires after a move/rename whose subject is id
//     onGone(),          // fires when the id is removed
//     onChange(entry),   // optional: any change to the id (write/patch too)
//   })
//   → returns an unsubscribe function.
//
// Implementation: subscribes to the supplied VFS instance and dispatches by matching the
// event's id against the held id. Since vfs/index.js now stamps `id`
// on every change event (and matches across move endpoints), there's
// no path-string juggling.

import type { AppVfs } from "./internal/vfs-instance.ts";

// The change-event fields this module dispatches on (vfs/index.js stamps
// them on every invalidate — see its file header).
interface FollowEvent {
  id?: string;
  fromId?: string;
  toId?: string;
  kind?: string;
  to?: string;
}

export interface FollowCallbacks {
  onPath?: (newPath: string | undefined) => unknown;
  onGone?: () => unknown;
  onChange?: (entry: unknown) => unknown;
}

export function followById(
  vfs: Pick<AppVfs, "subscribe" | "statById">,
  id: string | null | undefined,
  { onPath, onGone, onChange }: FollowCallbacks = {},
) {
  if (!id) return () => {};
  let active = true;
  let latestDelivery: object | null = null;
  const isCurrent = (receipt: object) => active && latestDelivery === receipt;
  // Cast: sdk/system/files/internal's subscribe still carries a call-site-union handler type
  // mid-conversion; the handler receives the invalidate event object.
  const handler = async (evt: FollowEvent) => {
    const eventId = evt.id || evt.fromId || evt.toId;
    if (!active || eventId !== id) return;
    const receipt = {};
    latestDelivery = receipt;
    if (evt.kind === "remove") {
      if (isCurrent(receipt)) onGone?.();
      return;
    }
    if (evt.kind === "move") {
      const newPath = evt.to;
      if (isCurrent(receipt)) onPath?.(newPath);
      if (!onChange || !isCurrent(receipt)) return;
      const entry = await vfs.statById(id).catch(() => null);
      if (isCurrent(receipt)) onChange(entry);
      return;
    }
    // Plain write/patch / mkdir on this id.
    if (!onChange || !isCurrent(receipt)) return;
    const entry = await vfs.statById(id).catch(() => null);
    if (isCurrent(receipt)) onChange(entry);
  };
  const unsubscribe = vfs.subscribe("/", handler as Parameters<typeof vfs.subscribe>[1]);
  return () => {
    if (!active) return;
    active = false;
    latestDelivery = null;
    unsubscribe();
  };
}
