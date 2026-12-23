import { loadOrCreate } from "../../../system/identity/internal/keys.ts";
import type { PeerProof } from "../../../system/yorenet/internal/peer-proof.ts";
import { proveRoom } from "../../internal/room-proof.ts";
import { join, type Room } from "../../rooms.ts";
import { APP, LOBBY } from "./protocol.ts";

interface SharedLobby {
  readonly pending: Promise<{ room: Room; proof: PeerProof }>;
  joined: { room: Room; proof: PeerProof } | null;
  owners: number;
}

let shared: SharedLobby | null = null;

/** The proofs of a Remote Desktop room, in which this end proves its own key. */
export function proveRemoteDesktopRoom(room: Room, name: string): PeerProof {
  return proveRoom(room, {
    app: APP,
    room: name,
    key: async () => (await loadOrCreate()).nostrPubkey,
  });
}

async function joinLobby(): Promise<{ room: Room; proof: PeerProof }> {
  const room = await join(LOBBY, { app: APP });
  return { room, proof: proveRemoteDesktopRoom(room, LOBBY) };
}

/** Trystero reuses a native room for an app/name pair. Keep exactly one Rooms
 * wrapper while host advertising and client discovery overlap on a desktop. */
export async function acquireRemoteDesktopLobby(): Promise<{
  room: Room;
  proof: PeerProof;
  release(): void;
}> {
  const owner = (shared ??= {
    pending: joinLobby(),
    joined: null,
    owners: 0,
  });
  owner.owners++;
  let joined: { room: Room; proof: PeerProof };
  try {
    joined = await owner.pending;
    owner.joined = joined;
  } catch (error) {
    if (--owner.owners === 0 && shared === owner) shared = null;
    throw error;
  }
  let released = false;
  return {
    ...joined,
    release() {
      if (released) return;
      released = true;
      if (--owner.owners === 0) {
        if (shared === owner) shared = null;
        owner.joined?.proof.stop();
        owner.joined?.room.leave();
      }
    },
  };
}
