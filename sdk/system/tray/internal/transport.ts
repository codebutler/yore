// Remote Tray transport installed inside an isolated app worker realm (#2703).
// On the main thread this stays null and tray.ts edits the tray model directly;
// inside a worker it forwards tray mutations to main and receives click /
// context-menu events back over the worker channel.

import type { TrayClickSample, TrayContextSample } from "./model.ts";
import type { TrayIconPatch, TrayIconSpec } from "../../tray.ts";

export interface TrayWorkerTransport {
  add(id: string, spec: TrayIconSpec): void;
  has(id: string): boolean;
  count(): number;
  update(id: string, patch: TrayIconPatch): void;
  flashActivity(id: string): void;
  remove(id: string): void;
  setPixels(id: string, width: number, height: number, rgba: Uint8Array): void;
  onClick(id: string, handler: ((e: TrayClickSample) => void) | null): void;
  onContextMenu(id: string, handler: ((e: TrayContextSample) => void) | null): void;
}

let transport: TrayWorkerTransport | null = null;

/** Install the remote tray transport for an app worker realm. */
export function setTrayWorkerTransport(next: TrayWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The active remote tray transport, or null on the main thread. */
export function trayWorkerTransport(): TrayWorkerTransport | null {
  return transport;
}
