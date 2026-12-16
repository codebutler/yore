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

// 4. ANGLE (link-angle.sh's prelinked object), when build-probe.sh linked it
//    (ANGLE_OBJECT). The object exports libGLESv2's EGL_* and gl* names.
//    A GLES 3 pbuffer context on Metal, cleared and read back.
interface Angle {
  EGL_GetPlatformDisplay(platform: number, native: null, attribs: BigInt64Array): number | null;
  EGL_Initialize(display: number, major: Int32Array, minor: Int32Array): number;
  EGL_ChooseConfig(
    display: number,
    attribs: Int32Array,
    configs: BigUint64Array,
    size: number,
    count: Int32Array,
  ): number;
  EGL_CreatePbufferSurface(display: number, config: number, attribs: Int32Array): number | null;
  EGL_CreateContext(
    display: number,
    config: number,
    share: null,
    attribs: Int32Array,
  ): number | null;
  EGL_MakeCurrent(display: number, draw: number, read: number, context: number): number;
  EGL_Terminate(display: number): number;
  glClearColor(r: number, g: number, b: number, a: number): void;
  glClear(mask: number): void;
  glReadPixels(
    x: number,
    y: number,
    w: number,
    h: number,
    format: number,
    type: number,
    out: Uint8Array,
  ): void;
  glGetString(name: number): { toString(): string } | null;
}
let angle: Angle | undefined;
try {
  angle = (dlopen as (path: string, descriptors: object) => { symbols: Angle })(process.execPath, {
    EGL_GetPlatformDisplay: { args: ["u32", "ptr", "ptr"], returns: "ptr" },
    EGL_Initialize: { args: ["ptr", "ptr", "ptr"], returns: "u32" },
    EGL_ChooseConfig: { args: ["ptr", "ptr", "ptr", "i32", "ptr"], returns: "u32" },
    EGL_CreatePbufferSurface: { args: ["ptr", "ptr", "ptr"], returns: "ptr" },
    EGL_CreateContext: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
    EGL_MakeCurrent: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "u32" },
    EGL_Terminate: { args: ["ptr"], returns: "u32" },
    glClearColor: { args: ["f32", "f32", "f32", "f32"], returns: "void" },
    glClear: { args: ["u32"], returns: "void" },
    glReadPixels: { args: ["i32", "i32", "i32", "i32", "u32", "u32", "ptr"], returns: "void" },
    glGetString: { args: ["u32"], returns: "cstring" },
  }).symbols;
} catch {
  line("angle", "not linked");
}
if (angle) {
  const EGL_NONE = 0x3038;
  const display = angle.EGL_GetPlatformDisplay(
    0x3202, // EGL_PLATFORM_ANGLE_ANGLE
    null,
    new BigInt64Array([0x3203n, 0x3489n, BigInt(EGL_NONE)]), // type: Metal
  );
  const major = new Int32Array(1);
  const minor = new Int32Array(1);
  const configs = new BigUint64Array(1);
  const count = new Int32Array(1);
  if (!display || !angle.EGL_Initialize(display, major, minor))
    throw new Error("angle: no display");
  // surface type pbuffer, renderable ES 3, RGBA 8888.
  const configAttribs = new Int32Array([
    0x3033,
    1,
    0x3040,
    0x40,
    0x3024,
    8,
    0x3023,
    8,
    0x3022,
    8,
    0x3021,
    8,
    EGL_NONE,
  ]);
  angle.EGL_ChooseConfig(display, configAttribs, configs, 1, count);
  const config = Number(configs[0] ?? 0n);
  const surface = angle.EGL_CreatePbufferSurface(
    display,
    config,
    new Int32Array([0x3057, 16, 0x3056, 16, EGL_NONE]),
  );
  const context = angle.EGL_CreateContext(
    display,
    config,
    null,
    new Int32Array([0x3098, 3, EGL_NONE]),
  );
  if (
    !count[0] ||
    !surface ||
    !context ||
    !angle.EGL_MakeCurrent(display, surface, surface, context)
  ) {
    throw new Error("angle: no GLES 3 context");
  }
  angle.glClearColor(0.2, 0.4, 0.6, 1);
  angle.glClear(0x4000);
  const pixel = new Uint8Array(4);
  angle.glReadPixels(0, 0, 1, 1, 0x1908, 0x1401, pixel);
  line("angle.egl", `${String(major[0])}.${String(minor[0])}`);
  line("angle.renderer", angle.glGetString(0x1f01)?.toString() ?? "");
  line("angle.pixel", Array.from(pixel).join(","));
  angle.EGL_Terminate(display);
}

// 5. Skia + SDL3 + Metal, linked into the executable.
process.env.YORE_SKIA_DYLIB = process.execPath;
const { abi } = await import("../scriptc/probes/skia-frame-static/abi.bun.ts");
const { runFrame } = await import("../scriptc/probes/skia-frame-static/frame.ts");
await runFrame(abi, "single");
