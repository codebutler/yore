import type { LinuxMode } from "./mode.ts";
import { applyDiskOverlayReadableStreamInPlace } from "../../../../apps/machines/disk-overlay.ts";
import { hasDocumentRuntime } from "../../../platform/runtime.ts";

export const PRESEEDED_STATE_FORMAT = "preseeded-state-v1" as const;
export const PRESEEDED_STATE_ENCODING = "gzip-cbhd-v1" as const;

/** Immutable image descriptor persisted with a Linux installation. It is the
 * identity of the base under that installation's incremental CBHD journal. */
export type LinuxStateBaseSource = {
  id: string;
  pkgId: string;
  isoName: string;
  version: number | string;
  url: string;
  bytes: number;
  sha256: string;
  minEngine: number;
  nixCacheBaseUrl: string | null;
};

export type LinuxStateBaseline = {
  source: LinuxStateBaseSource;
  overlay: Blob;
  diskBytes: number;
  systemPath: string;
  generation: number;
  mode: LinuxMode;
};

type BaselineWorkerReply =
  | { type: "progress"; written: number; total: number }
  | { type: "done" }
  | { type: "error"; error: string };

/** Expand an immutable gzip CBHD base directly into the shared state disk.
 * Browsers do the decompression and sector replay in a module worker: the
 * SharedArrayBuffer is visible to both sides, so there is no giant return copy
 * and the desktop stays responsive. The direct path is for DOM-less tests. */
export async function applyLinuxStateBaseline(
  target: Uint8Array,
  overlay: Blob,
  expectedBlockSize: number,
  onProgress?: (written: number, total: number) => void,
): Promise<void> {
  if (!(target.buffer instanceof SharedArrayBuffer)) {
    throw new Error("Linux state baseline requires a shared state disk.");
  }
  if (!hasDocumentRuntime()) {
    await applyDiskOverlayReadableStreamInPlace(
      target,
      overlay.stream().pipeThrough(new DecompressionStream("gzip")),
      expectedBlockSize,
      onProgress,
    );
    return;
  }
  const worker = new Worker(new URL("./state-baseline-worker.ts", import.meta.url), {
    type: "module",
  });
  try {
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<BaselineWorkerReply>) => {
        if (event.data.type === "progress") {
          onProgress?.(event.data.written, event.data.total);
        } else if (event.data.type === "done") {
          resolve();
        } else {
          reject(new Error(event.data.error));
        }
      };
      worker.onerror = (event) => {
        reject(new Error(event.message || "Linux state baseline worker failed."));
      };
      worker.postMessage({ buffer: target.buffer, overlay, expectedBlockSize });
    });
  } finally {
    worker.terminate();
  }
}

type ImageManifest = {
  format?: unknown;
  stateDisk?: {
    member?: unknown;
    encoding?: unknown;
    diskBytes?: unknown;
    system?: unknown;
    generation?: unknown;
    mode?: unknown;
  };
};

export function parseStateBaselineManifest(
  value: unknown,
  expectedMode: LinuxMode,
): {
  member: string;
  diskBytes: number;
  systemPath: string;
  generation: number;
  mode: LinuxMode;
} | null {
  const manifest = value as ImageManifest;
  if (manifest?.format !== PRESEEDED_STATE_FORMAT) return null;
  const state = manifest.stateDisk;
  if (!state || state.encoding !== PRESEEDED_STATE_ENCODING) {
    throw new Error("Linux image has an unsupported state baseline encoding.");
  }
  if (state.member !== "state-baseline.cbhd.gz") {
    throw new Error("Linux image has an invalid state baseline member.");
  }
  if (!Number.isSafeInteger(state.diskBytes) || Number(state.diskBytes) <= 0) {
    throw new Error("Linux image has an invalid state disk size.");
  }
  if (!Number.isSafeInteger(state.generation) || Number(state.generation) < 1) {
    throw new Error("Linux image has an invalid initial generation.");
  }
  if (state.mode !== expectedMode) {
    throw new Error(`Linux image mode ${String(state.mode)} does not match ${expectedMode}.`);
  }
  if (typeof state.system !== "string" || !state.system.startsWith("/nix/store/")) {
    throw new Error("Linux image has an invalid initial system path.");
  }
  return {
    member: state.member,
    diskBytes: Number(state.diskBytes),
    systemPath: state.system,
    generation: Number(state.generation),
    mode: expectedMode,
  };
}
