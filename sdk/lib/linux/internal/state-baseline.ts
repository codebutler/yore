import type { NixWasmMode } from "./mode.ts";
import { workerHost } from "../../../platform/worker-host.ts";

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
  mode: NixWasmMode;
};

type BaselineWorkerReply =
  | { type: "progress"; written: number; total: number }
  | { type: "done" }
  | { type: "error"; error: string };

/** Expand an immutable gzip CBHD base directly into the shared state disk.
 * Every host does the decompression and sector replay in a module worker: the
 * SharedArrayBuffer is visible to both sides, so there is no giant return copy
 * and the desktop stays responsive. */
export async function applyLinuxStateBaseline(
  target: Uint8Array,
  overlay: Blob,
  expectedBlockSize: number,
  onProgress?: (written: number, total: number) => void,
): Promise<void> {
  if (!(target.buffer instanceof SharedArrayBuffer)) {
    throw new Error("Linux state baseline requires a shared state disk.");
  }
  const owned = workerHost().createModuleWorker(
    new URL("./state-baseline-worker.ts", import.meta.url),
  );
  const { worker, signal } = owned;
  try {
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener(
        "abort",
        () => {
          // AbortSignal.reason may be any value; preserve the cancellation reason exactly.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(signal.reason);
        },
        { once: true },
      );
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
    await owned.dispose();
  }
}

export function parseStateBaselineManifest(
  value: unknown,
  expectedMode: NixWasmMode,
): {
  member: string;
  diskBytes: number;
  systemPath: string;
  generation: number;
  mode: NixWasmMode;
} | null {
  if (
    typeof value !== "object" ||
    value === null ||
    !("format" in value) ||
    value.format !== PRESEEDED_STATE_FORMAT
  )
    return null;
  const state = "stateDisk" in value ? value.stateDisk : undefined;
  if (
    typeof state !== "object" ||
    state === null ||
    !("encoding" in state) ||
    state.encoding !== PRESEEDED_STATE_ENCODING
  ) {
    throw new Error("Linux image has an unsupported state baseline encoding.");
  }
  if (!("member" in state) || state.member !== "state-baseline.cbhd.gz") {
    throw new Error("Linux image has an invalid state baseline member.");
  }
  if (
    !("diskBytes" in state) ||
    typeof state.diskBytes !== "number" ||
    !Number.isSafeInteger(state.diskBytes) ||
    state.diskBytes <= 0
  ) {
    throw new Error("Linux image has an invalid state disk size.");
  }
  if (
    !("generation" in state) ||
    typeof state.generation !== "number" ||
    !Number.isSafeInteger(state.generation) ||
    state.generation < 1
  ) {
    throw new Error("Linux image has an invalid initial generation.");
  }
  const mode = "mode" in state ? state.mode : undefined;
  if (mode !== expectedMode) {
    // Error diagnostics retain the original native coercion of a foreign manifest value.
    throw new Error(`Linux image mode ${String(mode)} does not match ${expectedMode}.`);
  }
  if (
    !("system" in state) ||
    typeof state.system !== "string" ||
    !state.system.startsWith("/nix/store/")
  ) {
    throw new Error("Linux image has an invalid initial system path.");
  }
  return {
    member: state.member,
    diskBytes: state.diskBytes,
    systemPath: state.system,
    generation: state.generation,
    mode: expectedMode,
  };
}
