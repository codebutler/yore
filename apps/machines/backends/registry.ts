// registry.js — maps backend id -> Backend. v86 is lazy-imported so the
// rest of the app (and tests) don't pull the engine in eagerly.
import { mockBackend } from "./mock.ts";
import type { Backend } from "./backend-types.ts";
import { propertyAt } from "../../../sdk/std/record.ts";

const LOADERS: Record<string, () => Promise<Backend>> = {
  v86: () => import("./v86.ts").then((m) => m.v86Backend),
  minivmac: () => import("./minivmac.ts").then((m) => m.minivmacBackend),
  basiliskii: () => import("./basiliskii.ts").then((m) => m.basiliskiiBackend),
  qemu: () => import("./qemu.ts").then((m) => m.qemuBackend),
  tinyemu: () => import("./tinyemu.ts").then((m) => m.tinyemuBackend),
  mock: () => Promise.resolve(mockBackend),
};

/** @type {Record<string, Backend>} */
const cache: Record<string, Backend> = { mock: mockBackend };

/** Resolve a backend by id (async — v86 loads on first use). */
export async function getBackend(id: string) {
  const cached = propertyAt(cache, id);
  if (cached) return cached;
  const loader = propertyAt(LOADERS, id);
  if (!loader) throw new Error(`Unknown backend: ${id}`);
  const backend = await loader();
  cache[id] = backend;
  return backend;
}

/** Backend ids offered in the production gallery (mock excluded). */
export const GALLERY_BACKEND_IDS = ["v86", "minivmac", "basiliskii", "qemu", "tinyemu"];

/**
 * Friendly backend names for UI that can't instantiate the backend (the details
 * pane, etc.). Mirrors each backend's `.label`; kept here so labels are
 * available synchronously without loading the engine module.
 * @type {Record<string, string>}
 */
export const BACKEND_LABELS: Record<string, string> = {
  v86: "v86 (x86 PC)",
  minivmac: "Mini vMac (68k Mac)",
  basiliskii: "Basilisk II (68k Mac)",
  qemu: "QEMU",
  tinyemu: "TinyEMU (RISC-V)",
};
