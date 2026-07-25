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
// @ts-nocheck — the emscripten module surface (Module.ccall/FS/HEAPU8) has no
// types; same posture as v86-worker.ts / qemu-worker.ts.

"use strict";

import createTinyEmu from "../../../../vendor/tinyemu/tinyemu-riscv64.mjs";

const scope = self;

scope.addEventListener("error", (ev) => {
  scope.postMessage({ type: "log", message: "error: " + (ev.message || ev) });
});
scope.addEventListener("unhandledrejection", (ev) => {
  scope.postMessage({
    type: "log",
    message: "unhandledrejection: " + (ev.reason?.message || ev.reason),
  });
});

let mod = null;
let Module = null;

// ── Native virtio-9p proxy (#658): in-flight T-messages awaiting the host's
// R-message. The engine hands us (queue_idx, desc_idx, bytes); we key them by
// a monotonic id for the round-trip to the main thread's 9P server. `gen`
// guards reset: replies minted against a torn-down machine are dropped before
// they can touch the rebuilt one's virtio queues.
let ninepGen = 0;
let ninepNextId = 1;
const ninepPending = new Map(); // id → { q, d, gen }
let lastDiskAct = 0;

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`fetch ${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function boot(msg) {
  const [bios, kernel, root] = await Promise.all([
    fetchBytes(msg.bios),
    fetchBytes(msg.kernel),
    fetchBytes(msg.root),
  ]);

  Module = {
    pcCols: msg.cols || 80,
    pcRows: msg.rows || 25,
    // guest → host: virtio-console output. `bytes` is a fresh Uint8Array copy
    // (pclib.js HEAPU8.slice), so transfer its buffer.
    pcOnConsole: (bytes) => scope.postMessage({ type: "console", bytes }, [bytes.buffer]),
    // guest → host: a frame the emulated NIC transmitted. Bridged to pc's
    // vnet LAN on the host side (transfer the buffer).
    pcOnNetTx: (frame) => scope.postMessage({ type: "net-send", frame }, [frame.buffer]),
    // guest → host: a raw 9P T-message from the virtio-9p proxy device
    // (#658). `bytes` is already a fresh copy (pclib.js HEAPU8.slice) —
    // transfer it to the main thread's shared 9P server.
    pcOn9pRequest: (q, d, bytes) => {
      const id = ninepNextId++;
      ninepPending.set(id, { q, d, gen: ninepGen });
      scope.postMessage({ type: "9p-request", id, bytes }, [bytes.buffer]);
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
    print: (s) => scope.postMessage({ type: "log", message: s }),
    printErr: (s) => scope.postMessage({ type: "log", message: s }),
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
  if (rc !== 0) throw new Error("pc_vm_start failed (rc=" + rc + ")");
  scope.postMessage({ type: "ready" });
}

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === "boot") {
    boot(m).catch((err) =>
      scope.postMessage({ type: "error", message: String(err?.message || err) }),
    );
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
      ninepGen++;
      ninepPending.clear();
      mod.ccall(
        "pc_vm_reset",
        "number",
        ["number", "string", "number", "number"],
        [m.ramMB, m.cmdline, m.net ? 1 : 0, m.fs9p ? 1 : 0],
      );
      break;
  }
};
