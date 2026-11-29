import type { RetroCommand, RetroGame } from "../../../platform/vendors/retro-worker-host.ts";

export interface StoredRecord {
  readonly timestamp: number;
  readonly mode: number;
  readonly contents: Uint8Array | null;
}

export interface RetroBoot extends RetroGame {
  readonly type: "boot";
  readonly base: string;
  readonly canvas: unknown;
  readonly displayPaced?: boolean;
  readonly scale?: number;
  readonly records: readonly [string, StoredRecord][];
  readonly debug?: boolean;
}

export type RetroWorkerCommand =
  | RetroBoot
  | { readonly type: "command"; readonly command: RetroCommand }
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  | { readonly type: "quit" };

export type RetroWorkerEvent =
  | { readonly type: "frame" | "started" | "quit-done" }
  | { readonly type: "log" | "warn" | "fatal"; readonly text: string }
  | { readonly type: "store"; readonly key: string; readonly record: StoredRecord | null }
  | {
      readonly type: "pcm";
      readonly sampleRate: number;
      readonly channels: Float32Array<ArrayBuffer>[];
    };

/** The pinned extract7z.js ASM_CONSTS post these three messages. */
export type ExtractorEvent =
  | { readonly t: 1 }
  | { readonly t: 2; readonly file: string; readonly size: number; readonly data: Uint8Array }
  | { readonly t: 4; readonly current: number; readonly total: number };
