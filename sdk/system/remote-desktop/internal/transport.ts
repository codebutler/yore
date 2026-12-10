// Remote Desktop policy + host transports installed inside an isolated app worker realm (#2703).

import type { RemoteDesktopAvailability } from "../../remote-desktop.ts";
import type { ClipboardSyncMode } from "./config.ts";

export interface ActiveRemoteDesktopSessionInfo {
  readonly sid: string;
  readonly peer: string;
  readonly name: string;
  readonly pubkey: string;
  readonly control: boolean;
}

export interface RemoteDesktopWorkerTransport {
  availability(): RemoteDesktopAvailability;
  onAvailabilityChanged(listener: () => void): () => void;
  setEnabled(on: boolean): boolean;
  setClipboardSync(mode: ClipboardSyncMode): boolean;
  setMaxViewers(count: number): boolean;
  setAllowResize(on: boolean): boolean;
  setAudioEnabled(on: boolean): boolean;
  setAllowPointerLock(on: boolean): boolean;
  forgetPeer(pubkey: string): boolean;
}

export interface RemoteDesktopHostWorkerTransport {
  activeSessions(): readonly ActiveRemoteDesktopSessionInfo[];
  createInvite(): Promise<string>;
  stopSession(sid?: string): void;
}

let transport: RemoteDesktopWorkerTransport | null = null;
let hostTransport: RemoteDesktopHostWorkerTransport | null = null;

export function setRemoteDesktopWorkerTransport(next: RemoteDesktopWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function remoteDesktopWorkerTransport(): RemoteDesktopWorkerTransport | null {
  return transport;
}

export function setRemoteDesktopHostWorkerTransport(
  next: RemoteDesktopHostWorkerTransport,
): () => void {
  hostTransport = next;
  return () => {
    if (hostTransport === next) hostTransport = null;
  };
}

export function remoteDesktopHostWorkerTransport(): RemoteDesktopHostWorkerTransport | null {
  return hostTransport;
}
