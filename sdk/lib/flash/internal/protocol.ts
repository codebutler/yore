import type {
  RuffleWorkerHost,
  RuffleEvent,
} from "../../../platform/vendors/ruffle-worker-host.ts";

/** Messages exchanged by the owned worker entry and its session. */
export interface Boot {
  readonly type: "boot";
  readonly base: string;
  readonly canvas: unknown;
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  readonly displayPaced?: boolean;
  readonly storage: readonly [string, string][];
  readonly swf: Uint8Array;
  readonly name: string;
  readonly debug?: boolean;
}

export type FlashCommand =
  | Boot
  | { readonly type: "load"; readonly swf: Uint8Array; readonly name: string }
  | { readonly type: "play" | "pause" }
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  | ({ readonly type: "input" } & Parameters<RuffleWorkerHost["dispatchInput"]>[0])
  | { readonly type: "quit" };

export type FlashEvent =
  | { readonly type: "event"; readonly event: RuffleEvent }
  | {
      readonly type: "pcm";
      readonly sampleRate: number;
      readonly channels: Float32Array<ArrayBuffer>[];
    }
  | { readonly type: "frame" | "quit-done" }
  | { readonly type: "log" | "fatal"; readonly text: string };
