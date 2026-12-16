// oxlint-disable-next-line typescript/triple-slash-reference -- these scripts sit outside every tsconfig, and wildcard module types must live in a non-module .d.ts.
/// <reference path="./assets.d.ts" />
// Single-file probe entry, compiled with `bun build --compile` by a fork Bun
// that relink.sh linked with static libraries. Everything it uses comes from
// the executable itself:
// - native code: bun:ffi opens the executable (process.execPath) and binds the
//   symbols relink.sh exported, so no dylib exists on disk;
// - resources: a font, two wasm modules, data and a worker are embedded with
//   `with { type: "file" }` and read from Bun's in-memory $bunfs.
// It then draws skia-frame-static's frame through the linked libyore-skia and
// presents it with Metal.
//
// Usage: <executable> <output directory>  (the PNG/RGBA land there)
// Build: see build-probe.sh.
// @ts-expect-error -- bun:ffi is provided only by the Bun runtime.
import { dlopen } from "bun:ffi";
import { readFileSync } from "node:fs";
import font from "../../../fonts/LiberationSans-Bold.ttf" with { type: "file" };
import ghostty from "../../../vendor/ghostty/ghostty-vt.wasm" with { type: "file" };

interface Tiny {
  bs_tiny_add(a: number, b: number): number;
  bs_tiny_hello(): { toString(): string };
  bs_tiny_table(i: number): number;
}
const open = dlopen as (path: string, descriptors: object) => { symbols: Tiny };
const line = (key: string, value: unknown) => {
  console.log(`${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
};

// 1. A tiny C library linked into the executable.
const tiny = open(process.execPath, {
  bs_tiny_add: { args: ["i32", "i32"], returns: "i32" },
  bs_tiny_hello: { args: [], returns: "cstring" },
  bs_tiny_table: { args: ["u32"], returns: "u32" },
}).symbols;
line("tiny.add", tiny.bs_tiny_add(2, 40));
line("tiny.hello", tiny.bs_tiny_hello().toString());
line("tiny.table", tiny.bs_tiny_table(2).toString(16));
try {
  open(process.execPath, { bs_tiny_unused: { args: [], returns: "u32" } });
  line("tiny.unused", "present");
} catch {
  line("tiny.unused", "dead-stripped");
}

// 2. Embedded resources, read from memory.
line("font.bytes", (await Bun.file(font).bytes()).length);
line("font.readFileSync", readFileSync(font).length);
// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const addWasm = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100,
  100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11,
]);
const added = await WebAssembly.instantiate(addWasm);
const add = added.instance.exports.add as (a: number, b: number) => number;
line("wasm.add", add(2, 40));
const terminal = await WebAssembly.compile(await Bun.file(ghostty).arrayBuffer());
line("wasm.ghostty.exports", WebAssembly.Module.exports(terminal).length);
const worker = new Worker(new URL("./worker.ts", import.meta.url).href);
const reply = await new Promise<unknown>((resolve, reject) => {
  worker.onmessage = (event: MessageEvent) => {
    resolve(event.data);
  };
  worker.onerror = (event: ErrorEvent) => {
    reject(new Error(event.message));
  };
  worker.postMessage(21);
});
line("worker", reply);
worker.terminate();

// 3. libdatachannel + Mbed TLS (C++ with threads and exceptions), when
//    build-probe.sh linked them (RTC_BUILD). No callbacks: the probe polls.
interface Rtc {
  rtcCreatePeerConnection(config: Uint8Array): number;
  rtcCreateDataChannel(pc: number, label: Uint8Array): number;
  rtcGetLocalDescription(pc: number, buffer: Uint8Array, size: number): number;
  rtcDeletePeerConnection(pc: number): number;
}
let rtc: Rtc | undefined;
try {
  rtc = (dlopen as (path: string, descriptors: object) => { symbols: Rtc })(process.execPath, {
    rtcCreatePeerConnection: { args: ["ptr"], returns: "i32" },
    rtcCreateDataChannel: { args: ["i32", "ptr"], returns: "i32" },
    rtcGetLocalDescription: { args: ["i32", "ptr", "i32"], returns: "i32" },
    rtcDeletePeerConnection: { args: ["i32"], returns: "i32" },
  }).symbols;
} catch {
  line("rtc", "not linked");
}
if (rtc) {
  const text = (s: string) => new TextEncoder().encode(`${s}\0`);
  const sdp = new Uint8Array(16384);
  // An unknown id throws inside libdatachannel; its C API catches and returns -1.
  line("rtc.invalidId", rtc.rtcGetLocalDescription(999, sdp, sdp.length));
  const pc = rtc.rtcCreatePeerConnection(new Uint8Array(256)); // all defaults
  const dc = rtc.rtcCreateDataChannel(pc, text("probe"));
  let length = -1;
  for (let i = 0; i < 100 && length <= 0; i++) {
    await Bun.sleep(20);
    length = rtc.rtcGetLocalDescription(pc, sdp, sdp.length);
  }
  const offer = new TextDecoder().decode(sdp.subarray(0, Math.max(0, length - 1)));
  line("rtc.peer", { pc: pc > 0, dc: dc > 0 });
  line("rtc.offer.fingerprint", /a=fingerprint:sha-256 /.test(offer));
  line("rtc.offer.datachannel", /m=application .* webrtc-datachannel/.test(offer));
  rtc.rtcDeletePeerConnection(pc);
}

// 4. Skia + SDL3 + Metal, linked into the executable.
process.env.YORE_SKIA_DYLIB = process.execPath;
const { abi } = await import("../scriptc/probes/skia-frame-static/abi.bun.ts");
const { runFrame } = await import("../scriptc/probes/skia-frame-static/frame.ts");
await runFrame(abi, "single");
