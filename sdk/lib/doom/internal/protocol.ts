import type {
  SdlCanvasTransfer,
  SdlWorkerHost,
} from "../../../platform/vendors/sdl2-software-worker-host.ts";

/** Messages exchanged by the owned worker entry and its session. */
export interface Boot {
  type: "boot";
  base: string;
  canvas: SdlCanvasTransfer;
  displayPaced?: boolean;
  sab: SharedArrayBuffer;
  sockets: MessagePort;
  files: { name: string; bytes: Uint8Array }[];
  arguments: string[];
}

export type DoomCommand =
  | Boot
  | ({ readonly type: "input" } & Parameters<SdlWorkerHost["dispatchInput"]>[0])
  | { readonly type: "quit" };

export type DoomEvent =
  | {
      readonly type: "audio";
      readonly sampleRate: number;
      readonly channels: Float32Array<ArrayBuffer>[];
    }
  | { readonly type: "exit"; readonly code: number }
  | { readonly type: "frame" | "ready" | "go" | "quit-done" }
  | { readonly type: "log" | "err" | "fatal"; readonly text: string };
