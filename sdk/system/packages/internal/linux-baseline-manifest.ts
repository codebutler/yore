/** Pure descriptor and manifest parser for preseeded Linux state baselines. */

export type NixWasmMode = "mmu" | "nommu";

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
