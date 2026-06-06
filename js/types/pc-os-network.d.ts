// App-facing type for the `pc-os/network` specifier.
//
// The SES module map binds a per-app AppNetwork INSTANCE (createNetwork(appId))
// to "pc-os/network", so an app's `import { joinRoom } from "pc-os/network"`
// resolves at RUNTIME to that instance's methods. The bare specifier would
// otherwise type-resolve (via the `pc-os/*` paths wildcard) to network.ts, which
// exports the `createNetwork` FACTORY — not the instance — so a more-specific
// `paths` entry points "pc-os/network" here, declaring the instance's surface as
// named exports.
//
// Mirrors AppNetwork in js/runtime/capabilities/network.ts — keep in sync (the
// runtime binding is the source of truth; this only describes its shape to tsc).
export type NetworkState = "offline" | "connecting" | "online";

export interface Action {
  send(data: unknown, target?: string | string[] | symbol): void;
  recv(handler: (data: unknown, peerId: string | symbol) => void): void;
}

export interface Room {
  makeAction(name: string): Action;
  onPeerJoin(handler: (peerId: string) => void): void;
  onPeerLeave(handler: (peerId: string) => void): void;
  getPeers(): string[];
  leave(): void;
}

/** Loopback target for Action.send — delivers to this peer's own recv handler. */
export const SELF: symbol;
export function ensureOnline(): Promise<void>;
export function getState(): NetworkState;
export function onState(handler: (state: NetworkState) => void): () => void;
export function joinRoom(roomId: string, opts?: { password?: string }): Room;
