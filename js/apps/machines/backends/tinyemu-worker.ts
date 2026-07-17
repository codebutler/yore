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
    ["number", "string", "number"],
    [msg.ramMB, msg.cmdline, msg.net ? 1 : 0],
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
      mod.ccall(
        "pc_vm_reset",
        "number",
        ["number", "string", "number"],
        [m.ramMB, m.cmdline, m.net ? 1 : 0],
      );
      break;
  }
};
