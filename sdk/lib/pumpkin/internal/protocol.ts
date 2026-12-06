import type {
  SdlCanvasTransfer,
  SdlWorkerHost,
} from "../../../platform/vendors/sdl2-software-worker-host.ts";
import type { PumpkinMode } from "./config.ts";

export interface PumpkinFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface PumpkinBoot {
  readonly type: "boot";
  readonly base: string;
  readonly mode: PumpkinMode;
  readonly canvas: SdlCanvasTransfer;
  readonly framePort?: MessagePort;
  readonly displayPaced?: boolean;
  readonly sab: SharedArrayBuffer;
  readonly installFiles: readonly PumpkinFile[];
}

export type PumpkinCommand =
  | PumpkinBoot
  | ({ readonly type: "input" } & Parameters<SdlWorkerHost["dispatchInput"]>[0])
  | { readonly type: "install"; readonly name: string; readonly bytes: Uint8Array }
  | { readonly type: "quit" };

export type PumpkinEvent =
  | {
      readonly type: "audio";
      readonly sampleRate: number;
      readonly channels: Float32Array<ArrayBuffer>[];
    }
  | { readonly type: "deployed"; readonly name: string }
  | { readonly type: "exit"; readonly code: number }
  | { readonly type: "frame" | "ready" | "go" | "quit-done" }
  | { readonly type: "log" | "err" | "fatal"; readonly text: string };
