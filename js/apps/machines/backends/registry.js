// registry.js — maps backend id -> Backend. v86 is lazy-imported so the
// rest of the app (and tests) don't pull the engine in eagerly.
import { mockBackend } from "./mock.js";
/** @typedef {import("./backend-types.js").Backend} Backend */

const LOADERS = {
  v86: () => import("./v86.js").then((m) => m.v86Backend),
  minivmac: () => import("./minivmac.js").then((m) => m.minivmacBackend),
  qemu: () => import("./qemu.js").then((m) => m.qemuBackend),
  mock: () => Promise.resolve(mockBackend),
};

/** @type {Record<string, Backend>} */
const cache = { mock: mockBackend };

/** Resolve a backend by id (async — v86 loads on first use). */
export async function getBackend(id) {
  if (cache[id]) return cache[id];
  const loader = LOADERS[id];
  if (!loader) throw new Error(`Unknown backend: ${id}`);
  cache[id] = await loader();
  return cache[id];
}

/** Backend ids offered in the production gallery (mock excluded). */
export const GALLERY_BACKEND_IDS = ["v86", "minivmac", "qemu"];

/**
 * Friendly backend names for UI that can't instantiate the backend (the details
 * pane, etc.). Mirrors each backend's `.label`; kept here so labels are
 * available synchronously without loading the engine module.
 * @type {Record<string, string>}
 */
export const BACKEND_LABELS = {
  v86: "v86 (x86 PC)",
  minivmac: "Mini vMac (68k Mac)",
  qemu: "QEMU (x86-64 PC)",
};
