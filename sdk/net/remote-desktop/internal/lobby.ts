import { join, type Room } from "../../rooms.ts";
import { APP, LOBBY } from "./protocol.ts";

interface SharedLobby {
  readonly pending: Promise<Room>;
  room: Room | null;
  owners: number;
}

let shared: SharedLobby | null = null;

/** Trystero reuses a native room for an app/name pair. Keep exactly one Rooms
 * wrapper while host advertising and client discovery overlap on a desktop. */
export async function acquireRemoteDesktopLobby(): Promise<{
  room: Room;
  release(): void;
}> {
  const owner = (shared ??= {
    pending: join(LOBBY, { app: APP }),
    room: null,
    owners: 0,
  });
  owner.owners++;
  let room: Room;
  try {
    room = await owner.pending;
    owner.room = room;
  } catch (error) {
    if (--owner.owners === 0 && shared === owner) shared = null;
    throw error;
  }
  let released = false;
  return {
    room,
    release() {
      if (released) return;
      released = true;
      if (--owner.owners === 0) {
        if (shared === owner) shared = null;
        owner.room?.leave();
      }
    },
  };
}
