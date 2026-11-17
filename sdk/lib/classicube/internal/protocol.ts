import type {
  ClassicubeCanvasTransfer,
  ClassicubeRequest,
  ClassicubeWorkerHost,
} from "../../../platform/vendors/classicube-worker-host.ts";

/** Structured-clone records shared by the owned session and worker entry. */
export interface StoredRecord {
  readonly timestamp: number;
  readonly mode: number;
  readonly contents: Uint8Array | null;
}

export interface Boot {
  readonly type: "boot";
  readonly base: string;
  readonly canvas: ClassicubeCanvasTransfer;
  readonly displayPaced?: boolean;
  readonly records: readonly [string, StoredRecord][];
}

export type ClassicubeCommand =
  | Boot
  | ({ readonly type: "input" } & Parameters<ClassicubeWorkerHost["dispatchInput"]>[0])
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  | { readonly type: "pointer-lock"; readonly locked: boolean }
  | { readonly type: "quit" };

export type ClassicubeEvent =
  | { readonly type: "store"; readonly key: string; readonly record: StoredRecord | null }
  | { readonly type: "request"; readonly request: ClassicubeRequest }
  | { readonly type: "frame" | "painted" | "quit-done" }
  | { readonly type: "log" | "err" | "status" | "fatal"; readonly text: string };
