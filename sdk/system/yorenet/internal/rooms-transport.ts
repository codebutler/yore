// Remote Rooms transport installed inside an isolated app worker realm (#2703).
// Lives under sdk/system/yorenet/internal/ so both sdk/net/rooms.ts (higher
// tier) and sdk/system/apps/internal/worker/worker-service-proxies.ts can
// import it without pointing up the layer ladder.

import type { RoomProof } from "./peer-proof.ts";

export type RemoteRoomSend = (data: unknown, target?: unknown, meta?: unknown) => unknown;
export type RemoteRoomReceive = (
  handler: (data: unknown, peerId: unknown, meta: unknown) => void,
) => void;

export interface RemoteTrysteroRoom {
  makeAction(name: string, binary?: boolean): [RemoteRoomSend, RemoteRoomReceive];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  getPeers(): Record<string, unknown> | null | undefined;
  /** Whose computers its peers are, as the page has it proven to itself. Once. */
  prove(): RoomProof;
  leave(): void;
}

export interface RemoteRoomJoinOptions {
  readonly app?: string;
  readonly password?: string;
}

export interface RoomsWorkerTransport {
  join(
    name: string,
    options: RemoteRoomJoinOptions,
  ): Promise<{ readonly peerId: string; readonly native: RemoteTrysteroRoom }>;
}

let transport: RoomsWorkerTransport | null = null;

/** Install the remote rooms transport for an app worker realm. */
export function setRoomsWorkerTransport(next: RoomsWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The active remote rooms transport, or null on the main thread. */
export function roomsWorkerTransport(): RoomsWorkerTransport | null {
  return transport;
}
