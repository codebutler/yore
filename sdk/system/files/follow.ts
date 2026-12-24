// followById(vfs, id, callbacks) — the editor-app contract for staying
// attached to a file across renames/moves/deletes.
//
// Apps that open a writable file resolve its inode at open time,
// then track it via this helper. Whenever the file's path changes
// (rename, move, also of a folder it is in, the Trash included),
// `onPath(newPath)` fires; when the file is removed for good, alone or with
// a folder it is in, `onGone()` fires.
//
//   followById(vfs, id, {
//     onPath(newPath),   // fires after a move/rename whose subject is id
//     onGone(),          // fires when the id is removed
//     onChange(entry),   // optional: any change to the id (write/patch too)
//   })
//   → returns an unsubscribe function.
//
// Implementation: subscribes to the supplied VFS instance and matches the
// event's id against the held id. An event of a folder names the folder only,
// so the file's own path is kept to know whether the file was in it.

import type { AppVfs } from "./internal/vfs-instance.ts";

// The change-event fields this module dispatches on (vfs/index.js stamps
// them on every invalidate — see its file header).
interface FollowEvent {
  id?: string;
  fromId?: string;
  toId?: string;
  kind?: string;
  path?: string;
  from?: string;
  to?: string;
  untold?: boolean;
}

export interface FollowCallbacks {
  onPath?: (newPath: string | undefined) => unknown;
  onGone?: () => unknown;
  onChange?: (entry: unknown) => unknown;
}

export function followById(
  vfs: Pick<AppVfs, "watch" | "statById" | "pathFor">,
  id: string | null | undefined,
  { onPath, onGone, onChange }: FollowCallbacks = {},
) {
  if (!id) return () => {};
  let active = true;
  let latestDelivery: object | null = null;
  const isFollowing = () => active;
  const isCurrent = (receipt: object) => active && latestDelivery === receipt;
  /** Where the file is, as far as it was told. */
  let at: string | undefined;
  let isGone = false;
  const where = () => at;
  /** Whether it is there, and in `folder`. */
  const isIn = (folder: string | undefined) =>
    Boolean(!isGone && folder && at?.startsWith(`${folder}/`));
  const look = async () => vfs.pathFor(id);
  /** What the first look has come to. */
  let first: "looking" | "found" | "nothing" | "failed" = "looking";
  const firstLook = () => first;
  const placed = look().then(
    (path) => {
      first = path === null ? "nothing" : "found";
      at ??= path ?? undefined;
    },
    () => {
      first = "failed";
    },
  );

  /** What the move or removal of another item is to the file: its own, when that
   *  is a folder it is in; else nothing. */
  async function throughFolder(evt: FollowEvent): Promise<FollowEvent | null> {
    if (evt.kind !== "move" && evt.kind !== "remove") return null;
    // (A storage that tells of each file itself knows better: a disk that was
    // pulled out has none of them, and they may be back.)
    if (evt.kind === "remove" && !evt.untold) return null;
    const wentWhileLooking = evt.kind === "remove" && firstLook() === "looking";
    if (where() === undefined) {
      await placed;
      // The folder moved while the file was looked for, which was found after it.
      const to = where();
      if (evt.kind === "move" && to !== undefined && isIn(evt.to)) return { kind: "move", to };
    }
    if (wentWhileLooking && firstLook() === "nothing" && where() === undefined) {
      // Nobody can say any more which folder it was in.
      const now = await look().catch(() => undefined);
      at ??= now ?? undefined;
      if (now !== null || where() !== undefined || isGone) return null;
      isGone = true;
      return { kind: "remove" };
    }
    const folder = evt.kind === "move" ? evt.from : evt.path;
    const was = where();
    if (!folder || !was || !isIn(folder)) return null;
    if (evt.kind === "move") {
      if (evt.to === undefined) return null;
      // (Kept at once: a move is told at both of its ends.)
      at = evt.to + was.slice(folder.length);
      return { kind: "move", to: at };
    }
    // It may have been moved out in the meantime. A look that fails says nothing.
    const now = await look().catch(() => undefined);
    if (now) at = now;
    if (now !== null || !isIn(folder)) return null;
    isGone = true;
    return { kind: "remove" };
  }

  // Cast: sdk/system/files/internal's subscribe still carries a call-site-union handler type
  // mid-conversion; the handler receives the invalidate event object.
  const handler = async (heard: FollowEvent) => {
    if (!active) return;
    const eventId = heard.id || heard.fromId || heard.toId;
    const evt = eventId === id ? heard : await throughFolder(heard);
    if (!isFollowing() || !evt) return;
    const receipt = {};
    latestDelivery = receipt;
    isGone = evt.kind === "remove";
    if (evt.kind === "remove") {
      if (isCurrent(receipt)) onGone?.();
      return;
    }
    if (evt.kind === "move") {
      const newPath = evt.to;
      at = newPath ?? at;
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
  const unsubscribe = vfs.watch("/", handler as Parameters<typeof vfs.watch>[1]);
  return () => {
    if (!active) return;
    active = false;
    latestDelivery = null;
    unsubscribe.cancel();
  };
}
