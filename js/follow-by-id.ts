// followById(id, callbacks) — the editor-app contract for staying
// attached to a file across renames/moves/deletes.
//
// Apps that open a writable file resolve its inode at open time,
// then track it via this helper. Whenever the file's path changes
// (rename, move, parent-folder rename), `onPath(newPath)` fires;
// when the file is removed entirely, `onGone()` fires.
//
//   followById(id, {
//     onPath(newPath),   // fires after a move/rename whose subject is id
//     onGone(),          // fires when the id is removed
//     onChange(entry),   // optional: any change to the id (write/patch too)
//   })
//   → returns an unsubscribe function.
//
// Implementation: subscribes globally and dispatches by matching the
// event's id against the held id. Since vfs/index.js now stamps `id`
// on every change event (and matches across move endpoints), there's
// no path-string juggling.

import { subscribe as vfsSubscribe, statById } from "./vfs/index.ts";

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
  id: string | null | undefined,
  { onPath, onGone, onChange }: FollowCallbacks = {},
) {
  if (!id) return () => {};
  // Cast: js/vfs's subscribe still carries a call-site-union handler type
  // mid-conversion; the handler receives the invalidate event object.
  const handler = async (evt: FollowEvent) => {
    const eventId = evt.id || evt.fromId || evt.toId;
    if (eventId !== id) return;
    if (evt.kind === "remove") {
      onGone?.();
      return;
    }
    if (evt.kind === "move") {
      const newPath = evt.to;
      onPath?.(newPath);
      if (onChange) onChange(await statById(id).catch(() => null));
      return;
    }
    // Plain write/patch / mkdir on this id.
    if (onChange) onChange(await statById(id).catch(() => null));
  };
  return vfsSubscribe("/", handler as Parameters<typeof vfsSubscribe>[1]);
}
