// registry.js — maps backend id -> Backend. v86 is lazy-imported so the
// rest of the app (and tests) don't pull the engine in eagerly.
//
// Where the computer runs machines itself (Linux's own QEMU), that takes the
// place of all the emulators of PCs; the small Macs keep theirs.
import { mockBackend } from "./mock.ts";
import type { Backend } from "./backend-types.ts";
import { machineHost } from "../../../sdk/lib/emulator/machines.ts";
import { propertyAt } from "../../../sdk/std/record.ts";

const LOADERS: Record<string, () => Promise<Backend>> = {
  v86: () => import("./v86.ts").then((m) => m.v86Backend),
  minivmac: () => import("./minivmac.ts").then((m) => m.minivmacBackend),
  basiliskii: () => import("./basiliskii.ts").then((m) => m.basiliskiiBackend),
  qemu: () => import("./qemu.ts").then((m) => m.qemuBackend),
  tinyemu: () => import("./tinyemu.ts").then((m) => m.tinyemuBackend),
  native: () => import("./native.ts").then((m) => m.nativeBackend),
  mock: () => Promise.resolve(mockBackend),
};

/** The ids whose machines the computer runs itself where it can. */
const NATIVE = new Set(["v86", "qemu", "tinyemu"]);

/** @type {Record<string, Backend>} */
const cache: Record<string, Backend> = { mock: mockBackend };

/** Resolve a backend by id (async — v86 loads on first use). */
export async function getBackend(asked: string) {
  const id = NATIVE.has(asked) && machineHost() ? "native" : asked;
  const cached = propertyAt(cache, id);
  if (cached) return cached;
  const loader = propertyAt(LOADERS, id);
  if (!loader) throw new Error(`Unknown backend: ${id}`);
  const backend = await loader();
  cache[id] = backend;
  return backend;
}

/** Every backend a machine may have been made for (mock excluded). */
export const BACKEND_IDS: readonly string[] = ["v86", "minivmac", "basiliskii", "qemu", "tinyemu"];

/** Backend ids offered in the gallery, for new machines. */
export const galleryBackendIds = (native = machineHost() !== null): readonly string[] =>
  native ? ["qemu", ...BACKEND_IDS.filter((id) => !NATIVE.has(id))] : BACKEND_IDS;

/**
 * Friendly backend names for UI that can't instantiate the backend (the details
 * pane, etc.). Mirrors each backend's `.label`; kept here so labels are
 * available synchronously without loading the engine module.
 */
const LABELS: Record<string, string> = {
  v86: "v86 (x86 PC)",
  minivmac: "Mini vMac (68k Mac)",
  basiliskii: "Basilisk II (68k Mac)",
  qemu: "QEMU",
  tinyemu: "TinyEMU (RISC-V)",
};
export const backendLabel = (id: string, native = machineHost() !== null): string =>
  (native && NATIVE.has(id) ? LABELS["qemu"] : propertyAt(LABELS, id)) ?? id;
