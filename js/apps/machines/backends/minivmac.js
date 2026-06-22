// minivmac.js — Mini vMac (68k Mac) backend. The engine runs off the main
// thread via js/wasm-worker/; this adapter creates the canvas, fetches the
// vendored ROM + disk (or a restored snapshot), and maps the harness handle
// onto the Machines VmHandle contract.
import { MINIVMAC_PROFILES } from "./minivmac-catalog.js";
import { startEngine } from "../../../wasm-worker/worker-host.js";
import { acquireSlot, releaseSlot } from "../../../emscripten-slot.js";
/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */

// The worker resolves import(engineUrl) against its OWN module URL
// (js/wasm-worker/), not the document — so a relative path or a
// root-absolute path both 404 under the /pc/ production base path.
// Resolve from THIS module's URL so we get a fully-qualified href that
// works regardless of where the worker lives.
// Four `../` from js/apps/machines/backends/ reaches the repo root (vendor/ is
// at root, unlike worker-host.js under js/ which is three). Fully-qualified so
// the worker's dynamic import(engineUrl) resolves regardless of page base path.
const ENGINE_URL = new URL("../../../../vendor/minivmac/minivmac.mjs", import.meta.url).href;

/**
 * Fetch a vendored asset and return its bytes.
 * Relative URLs resolve against document.baseURI (correct under /pc/).
 * @param {string} url
 * @returns {Promise<Uint8Array>}
 */
async function bytesOf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Failed to load ${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/** @type {Backend} */
export const minivmacBackend = {
  id: "minivmac",
  label: "Mini vMac (68k Mac)",
  exclusive: true,
  catalog() {
    return MINIVMAC_PROFILES;
  },
  async boot(container, profile, savedState) {
    // Acquire before any await so two near-simultaneous launches can't both pass.
    acquireSlot("minivmac", "Mini vMac");
    try {
      // Mirror v86's screen-wrapper so the existing .machines-v86-screen
      // letterbox/fit CSS applies to the Mac canvas without extra rules.
      const screen = document.createElement("div");
      screen.className = "machines-v86-screen";
      const canvas = document.createElement("canvas");
      canvas.width = 512;
      canvas.height = 342; // native Mac Plus resolution
      screen.appendChild(canvas);
      container.appendChild(screen);

      const romBytes = await bytesOf(profile.config.rom);
      // savedState (a Blob) overrides the vendored disk so the VM restores
      // where it left off instead of booting fresh.
      const diskBytes = savedState
        ? new Uint8Array(await savedState.arrayBuffer())
        : await bytesOf(profile.config.disk);

      const engine = await startEngine({
        engineUrl: ENGINE_URL,
        canvas,
        // .buffer type is ArrayBufferLike; cast to ArrayBuffer (fetch always
        // returns a plain ArrayBuffer, not a SharedArrayBuffer).
        romBytes: /** @type {ArrayBuffer} */ (romBytes.buffer),
        diskBytes: /** @type {ArrayBuffer} */ (diskBytes.buffer),
      });

      /** @type {VmHandle} */
      return {
        pause() {
          engine.pause();
        },
        resume() {
          engine.resume();
        },
        reset() {
          engine.reset();
        },
        async saveState() {
          const bytes = await engine.readDisk(0);
          // readDisk may return a Uint8Array backed by a SharedArrayBuffer;
          // copy into a plain ArrayBuffer so Blob can accept it.
          const plain = bytes ? new Uint8Array(bytes) : new Uint8Array(0);
          return new Blob([plain]);
        },
        async destroy() {
          engine.destroy();
          screen.remove();
          releaseSlot("minivmac");
        },
      };
    } catch (err) {
      releaseSlot("minivmac");
      throw err;
    }
  },
};
