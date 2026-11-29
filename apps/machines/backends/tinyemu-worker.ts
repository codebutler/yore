// tinyemu-worker.ts — runs the TinyEMU (wasm) RISC-V emulator OFF the main
// thread (the workers rule). A MODULE worker: the vendored engine
// (vendor/tinyemu/tinyemu-riscv64.mjs) is an emscripten `-sEXPORT_ES6` factory,
// statically imported below. TinyEMU's run loop is `emscripten_async_call`
// (setTimeout), so it drives itself entirely within THIS worker — no
// PROXY_TO_PTHREAD, no nested pthreads, no emscripten-slot exclusivity (several
// TinyEMU VMs can coexist).
//
// The machine is a text console (console=hvc0), not a framebuffer: guest output
// bytes come from the engine's virtio-console (pcOnConsole) and are posted to
// the host, which feeds them to xterm.js; keystrokes flow back as "input".
//
// Boot is self-contained: the host hands us same-origin URLs for the three
// vendored guest files (bios/kernel/rootfs); we fetch them, write them into
// MEMFS at /pack/, and call pc_vm_start. Nothing streams at runtime.
//
// Teardown: the host terminates this worker — the whole module dies with it.
//
// The platform adapter describes the pinned Emscripten worker ABI.

"use strict";

import { createTinyEmu } from "./tinyemu-worker-host.ts";
import type { TinyEmuModule, TinyEmuOptions } from "./tinyemu-worker-host.ts";
import { prepareEmscriptenWorker } from "../../../sdk/lib/emulator/worker-env.ts";
import {
  packFromTinyEmuDirties,
  TINYEMU_BLOCK_SIZE,
  unpackDiskOverlay,
} from "../../../sdk/lib/emulator/disk-overlay.ts";

interface MachineConfig {
  ramMB: number;
  cmdline: string;
  net: boolean;
  fs9p: boolean;
}
interface BootMessage extends MachineConfig {
  type: "boot";
  bios: string;
  kernel: string;
  root: string;
  cols: number;
  rows: number;
  diskOverlay?: ArrayBuffer | null;
}
type WorkerMessage =
  | BootMessage
  | ({ type: "reset" } & MachineConfig)
  | { type: "input"; bytes: Uint8Array }
  | { type: "net-recv"; frame: Uint8Array }
  | { type: "9p-reply"; id: number; bytes: Uint8Array }
  | { type: "resize"; cols: number; rows: number }
  | { type: "pause" | "resume" }
  | { type: "save-disk"; id: number };

const scope = self;

function errorText(reason: unknown): string {
  const message =
    reason !== null &&
    (typeof reason === "object" || typeof reason === "function") &&
    "message" in reason
      ? reason.message
      : undefined;
  return String(message || reason);
}

scope.addEventListener("error", (ev) => {
  scope.postMessage({ type: "log", message: "error: " + errorText(ev.message || ev) });
});
scope.addEventListener("unhandledrejection", (ev) => {
  scope.postMessage({
    type: "log",
    message: "unhandledrejection: " + errorText(ev.reason),
  });
});

let mod: TinyEmuModule | null = null;
let Module: TinyEmuOptions | null = null;

// ── Native virtio-9p proxy (#658): in-flight T-messages awaiting the host's
// R-message. The engine hands us (queue_idx, desc_idx, bytes); we key them by
// a monotonic id for the round-trip to the main thread's 9P server. `gen`
// guards reset: replies minted against a torn-down machine are dropped before
// they can touch the rebuilt one's virtio queues.
let ninepGen = 0;
let ninepNextId = 1;
const ninepPending = new Map<number, { q: number; d: number; gen: number }>(); // id → { q, d, gen }
let lastDiskAct = 0;

/** Last known durable overlay (boot seed + refreshed after each export).
 *  Re-applied after guest Reset so COW cells survive machine rebuild. */
let seededOverlay: Uint8Array | null = null;

async function fetchBytes(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`fetch ${url}: ${String(r.status)}`);
  return new Uint8Array(await r.arrayBuffer());
}

function applyOverlayBytes(bytes: Uint8Array) {
  const active = mod;
  if (!active) throw new Error("TinyEMU disk overlay requires a running module");
  const { blockSize, blocks } = unpackDiskOverlay(bytes);
  if (blockSize !== TINYEMU_BLOCK_SIZE) {
    throw new Error(`expected ${String(TINYEMU_BLOCK_SIZE)}-byte blocks, got ${String(blockSize)}`);
  }
  const ptr = active.ccall("malloc", "number", ["number"], [TINYEMU_BLOCK_SIZE]);
  try {
    for (const b of blocks) {
      active.HEAPU8.set(b.data, ptr);
      active.ccall(
        "pc_disk_apply_dirty",
        "number",
        ["number", "number", "number"],
        [b.index, ptr, TINYEMU_BLOCK_SIZE],
      );
    }
  } finally {
    active.ccall("free", null, ["number"], [ptr]);
  }
}

/** Pack current COW dirties into a fresh CBHD Uint8Array (or null if none). */
function exportOverlayBytes() {
  const active = mod;
  if (!active) throw new Error("TinyEMU disk export requires a running module");
  const count = active.ccall("pc_disk_dirty_count", "number", [], []);
  if (count <= 0) return null;
  const idxPtr = active.ccall("malloc", "number", ["number"], [count * 4]);
  const dataPtr = active.ccall("malloc", "number", ["number"], [count * TINYEMU_BLOCK_SIZE]);
  try {
    const n = active.ccall(
      "pc_disk_export_dirties",
      "number",
      ["number", "number", "number"],
      [idxPtr, dataPtr, count],
    );
    if (n <= 0) return null;
    const indices = Array.from(new Uint32Array(active.HEAPU8.buffer, idxPtr, n));
    const data = new Uint8Array(n * TINYEMU_BLOCK_SIZE);
    data.set(new Uint8Array(active.HEAPU8.buffer, dataPtr, n * TINYEMU_BLOCK_SIZE));
    return packFromTinyEmuDirties(indices, data, n);
  } finally {
    active.ccall("free", null, ["number"], [idxPtr]);
    active.ccall("free", null, ["number"], [dataPtr]);
  }
}

async function boot(msg: BootMessage) {
  const engineUrl = new URL("../../../vendor/tinyemu/tinyemu-riscv64.mjs", import.meta.url).href;
  const wasmBinary = await prepareEmscriptenWorker(engineUrl, "tinyemu-riscv64.wasm");
  const [bios, kernel, root] = await Promise.all([
    fetchBytes(msg.bios),
    fetchBytes(msg.kernel),
    fetchBytes(msg.root),
  ]);

  Module = {
    ...(wasmBinary ? { wasmBinary } : {}),
    pcCols: msg.cols || 80,
    pcRows: msg.rows || 25,
    // guest → host: virtio-console output. `bytes` is a fresh Uint8Array copy
    // (pclib.js HEAPU8.slice), so transfer its buffer.
    pcOnConsole: (bytes) => {
      scope.postMessage({ type: "console", bytes }, { transfer: [bytes.buffer] });
    },
    // guest → host: a frame the emulated NIC transmitted. Bridged to pc's
    // vnet LAN on the host side (transfer the buffer).
    pcOnNetTx: (frame) => {
      scope.postMessage({ type: "net-send", frame }, { transfer: [frame.buffer] });
    },
    // guest → host: a raw 9P T-message from the virtio-9p proxy device
    // (#658). `bytes` is already a fresh copy (pclib.js HEAPU8.slice) —
    // transfer it to the main thread's shared 9P server.
    pcOn9pRequest: (q, d, bytes) => {
      const id = ninepNextId++;
      ninepPending.set(id, { q, d, gen: ninepGen });
      scope.postMessage({ type: "9p-request", id, bytes }, { transfer: [bytes.buffer] });
    },
    // guest → host: virtio-block rootfs activity (status-bar HDD LED).
    pcOnDiskActivity: () => {
      const t = Date.now();
      if (t - lastDiskAct < 100) return;
      lastDiskAct = t;
      scope.postMessage({ type: "disk-activity", kind: "hdd", id: "root" });
    },
    // Route the engine's stdout (kernel printf via emscripten) to the host log
    // rather than the worker's own console, so it's visible in one place.
    print: (s) => {
      scope.postMessage({ type: "log", message: s });
    },
    printErr: (s) => {
      scope.postMessage({ type: "log", message: s });
    },
  };

  mod = await createTinyEmu(Module);
  mod.FS.mkdir("/pack");
  mod.FS.writeFile("/pack/bios.bin", bios);
  mod.FS.writeFile("/pack/kernel.bin", kernel);
  mod.FS.writeFile("/pack/root.bin", root);

  const rc = mod.ccall(
    "pc_vm_start",
    "number",
    ["number", "string", "number", "number"],
    [msg.ramMB, msg.cmdline, msg.net ? 1 : 0, msg.fs9p ? 1 : 0],
  );
  if (rc !== 0) throw new Error("pc_vm_start failed (rc=" + String(rc) + ")");
  // Seed the COW table from the durable CBHD overlay so prior guest writes
  // reappear AND re-export on the next saveDisk (baking into root.bin would
  // hide them from sector_table).
  if (msg.diskOverlay && msg.diskOverlay.byteLength) {
    try {
      seededOverlay = new Uint8Array(msg.diskOverlay);
      applyOverlayBytes(seededOverlay);
    } catch (err) {
      seededOverlay = null;
      scope.postMessage({
        type: "log",
        message: "disk overlay apply failed: " + errorText(err),
      });
    }
  }
  scope.postMessage({ type: "ready" });
}

scope.onmessage = (e: MessageEvent<WorkerMessage>) => {
  const m = e.data;
  if (m.type === "boot") {
    boot(m).catch((err: unknown) => {
      scope.postMessage({ type: "error", message: errorText(err) });
    });
    return;
  }
  if (!mod) return;
  switch (m.type) {
    case "input": {
      const b = m.bytes;
      mod.ccall("pc_console_queue", null, ["array", "number"], [b, b.length]);
      break;
    }
    case "net-recv": {
      // host → guest: an inbound frame from the vnet LAN.
      const f = m.frame;
      mod.ccall("pc_net_rx", null, ["array", "number"], [f, f.length]);
      break;
    }
    case "9p-reply": {
      // host → guest: the complete 9P R-message for an in-flight T-message.
      // Heap-allocate the frame (NOT ccall "array" — that's stack-allocated,
      // and an R-message can be up to msize ≈ 32 KB) and complete the virtio
      // desc via the engine's pc_9p_reply export. Replies from a machine
      // generation that has since been reset are dropped.
      const p = ninepPending.get(m.id);
      if (!p) break;
      ninepPending.delete(m.id);
      if (p.gen !== ninepGen) break;
      const bytes = m.bytes;
      const ptr = mod.ccall("malloc", "number", ["number"], [bytes.length]);
      try {
        mod.HEAPU8.set(bytes, ptr);
        mod.ccall(
          "pc_9p_reply",
          null,
          ["number", "number", "number", "number"],
          [p.q, p.d, ptr, bytes.length],
        );
      } finally {
        mod.ccall("free", null, ["number"], [ptr]);
      }
      break;
    }
    case "resize":
      if (!Module) throw new Error("TinyEMU resize requires its module options");
      Module.pcCols = m.cols;
      Module.pcRows = m.rows;
      mod.ccall("pc_console_resize", null, [], []);
      break;
    case "pause":
      mod.ccall("pc_vm_pause", null, [], []);
      break;
    case "resume":
      mod.ccall("pc_vm_resume", null, [], []);
      break;
    case "reset":
      // Invalidate in-flight 9P round-trips before the machine rebuilds — a
      // late reply must not complete a desc on the NEW machine's queues.
      // Capture live dirties first so guest Reset keeps the hard disk.
      try {
        const live = exportOverlayBytes();
        if (live && live.byteLength > 16) seededOverlay = live;
      } catch {
        /* best-effort */
      }
      ninepGen++;
      ninepPending.clear();
      mod.ccall(
        "pc_vm_reset",
        "number",
        ["number", "string", "number", "number"],
        [m.ramMB, m.cmdline, m.net ? 1 : 0, m.fs9p ? 1 : 0],
      );
      if (seededOverlay) {
        try {
          applyOverlayBytes(seededOverlay);
        } catch (err) {
          scope.postMessage({
            type: "log",
            message: "disk overlay re-apply after reset failed: " + errorText(err),
          });
        }
      }
      break;
    case "save-disk": {
      // Pack COW dirty sectors into CBHD for the VM's disks/hda overlay.
      try {
        const packed = exportOverlayBytes();
        if (!packed || packed.byteLength <= 16) {
          scope.postMessage({ type: "save-disk-result", id: m.id, buf: new ArrayBuffer(0) });
          break;
        }
        seededOverlay = packed;
        const copy = new Uint8Array(packed.byteLength);
        copy.set(packed);
        scope.postMessage(
          { type: "save-disk-result", id: m.id, buf: copy.buffer },
          { transfer: [copy.buffer] },
        );
      } catch (err) {
        scope.postMessage({
          type: "save-disk-result",
          id: m.id,
          error: errorText(err),
        });
      }
      break;
    }
  }
};
