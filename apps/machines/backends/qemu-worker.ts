// qemu-worker.js — runs the QEMU (wasm) system emulator OFF the main thread.
//
// This is a MODULE worker: the vendored qemu-wasm engine (vendor/qemu/) is an
// emscripten `-sEXPORT_ES6` build (a default-export factory), dynamically
// imported from the same-origin URL the host hands us. QEMU itself runs
// `main()` on a *nested* worker pthread (`-sPROXY_TO_PTHREAD`), so even this
// worker's JS context only does display/input marshalling — the emulation
// never blocks anything.
//
// Display: the engine carries a custom `-display wasm` backend (vendored
// patch — vendor/qemu/wasm-display.patch) that mirrors the guest framebuffer
// into a shadow buffer in wasm memory and exports pollable getters. We poll
// the frame seq at ~30fps, swizzle the surface's BGRX into transferable RGBA
// bytes, and ship the same renderer-neutral "frame" message as v86-worker.
// rAF doesn't exist in workers and is hijacked by PROXY_TO_PTHREAD anyway —
// the pump is a plain setInterval.
//
// Input/control: the same patch exports `qemu_wasm_input(type,a,b)` — a
// lock-free ring the QEMU iothread drains. Key events arrive from the host as
// QKeyCode NAMES (see qemu-keymap.js) and are resolved to the engine's
// numeric enum once via the exported `qemu_wasm_qcode(name)` resolver
// (numeric values are qapi-generated per build — never hardcode them).
//
// Save-state: `WASM_CTL_SAVE` runs a SYNCHRONOUS whole-VM save (the HMP
// savevm sequence) to /state.bin in MEMFS on QEMU's main loop — the
// thread-based `migrate file:` path wedges on this wasm build, see the patch
// header. We poll `qemu_wasm_save_status()` and post the file's bytes back.
// Restore = the host passing savedState, which we write to MEMFS and boot
// with `-incoming file:/state.bin` (the stream IS a migration stream).
//
// Teardown: the host simply terminates this worker — the engine's pthread
// workers are OUR nested children, so the whole tree dies with us. No global
// state survives (each boot imports a fresh module instance), which is why
// qemu does NOT need the emscripten-slot exclusivity of the classic-glue
// engines.
//
// The platform adapter describes the pinned Emscripten worker ABI.

"use strict";

import { createSynchronousBlobReader as createQemuDiskReader } from "../../../sdk/lib/emulator/worker-env.ts";

import { createQemu, qemuAudioModule, qemuVsockModule } from "./qemu-worker-host.ts";
import type {
  QemuModule,
  QemuOptions,
  QemuFs,
  QemuFileNode,
  QemuRead,
  QemuWrite,
} from "./qemu-worker-host.ts";

interface MediaConfig {
  url: string;
  size: number;
  chunkSize?: number;
  lazy?: boolean;
  blob?: Blob | null;
  kind?: string;
}
interface InitMessage {
  type: "init";
  files: Record<string, string | undefined>;
  pack: string[];
  engineJs: string;
  args: string[];
  media?: MediaConfig | null;
  savedState?: ArrayBuffer | null;
  diskOverlay?: ArrayBuffer | null;
  net?: boolean;
  ctlVsock?: boolean;
  audioDebug?: boolean;
  chrSlots?: number[];
  monitorSlot?: number;
  clip?: boolean;
  audio?: boolean;
}
type WorkerMessage =
  | InitMessage
  | { type: "key"; name: string; down: boolean }
  | { type: "mouse-delta"; dx: number; dy: number }
  | { type: "mouse-abs"; x: number; y: number }
  | { type: "mouse-button"; mask: number }
  | { type: "mouse-wheel"; delta: number }
  | { type: "net-recv"; frame: Uint8Array }
  | { type: "vsock-in"; packet: Uint8Array }
  | { type: "serial-in"; uart: number; data: Uint8Array }
  | { type: "insert-cd"; id: number; data: ArrayBuffer }
  | { type: "eject-cd" | "clip-owns" | "save" | "save-disk"; id: number }
  | { type: "clip-in"; text: string }
  | { type: "pause" | "resume" | "reset" | "destroy" };

function errorText(reason: unknown): string {
  const message =
    reason !== null &&
    (typeof reason === "object" || typeof reason === "function") &&
    "message" in reason
      ? reason.message
      : undefined;
  return String(message || reason);
}

import {
  packFromQemuDirties,
  QEMU_DEFAULT_BLOCK_SIZE,
  unpackToQemuDirties,
} from "../../../sdk/lib/emulator/disk-overlay.ts";

self.addEventListener("error", (ev) => {
  self.postMessage({
    type: "worker-log",
    message:
      "error: " +
      errorText(ev.message || ev) +
      " @" +
      (ev.filename || "?") +
      ":" +
      String(ev.lineno || 0),
  });
});
self.addEventListener("unhandledrejection", (ev) => {
  self.postMessage({
    type: "worker-log",
    message: "unhandledrejection: " + errorText(ev.reason),
  });
});

// Input/control event types — MUST match the enum in the engine patch
// (vendor/qemu/wasm-display.patch ui/wasm.c).
const INPUT_KEY = 0;
const INPUT_MOUSE_REL = 1;
const INPUT_MOUSE_BTN = 2;
const INPUT_WHEEL = 3;
const CTL_PAUSE = 4;
const CTL_RESUME = 5;
const CTL_RESET = 6;
const CTL_SAVE = 7;
const CTL_CLIP_SET = 8;
const INPUT_MOUSE_ABS = 9; // a = x, b = y (both 0..0x7fff, normalized)

const SAVE_IDLE = 0;
const SAVE_DONE = 2;
const SAVE_FAILED = 3;

let engine: QemuModule | null = null; // the emscripten module instance
let frameTimer = 0;
let netTimer = 0;
let netTxTail = 0;
let chrTimer = 0;
let chrRingSize = 0;
let clipTimer = 0;
let audioTimer = 0;
let clipOutSeq = 0;
let lastSeq = -1;
let lastW = 0;
let lastH = 0;
let firstFrameSent = false;
/** @type {Map<string, number>} QKeyCode name -> engine enum value */
const qcodeCache: Map<string, number> = new Map();

function qcode(name: string) {
  if (!engine) throw new Error("QEMU key code lookup requires a running engine");
  let v = qcodeCache.get(name);
  if (v === undefined) {
    v = engine.ccall("qemu_wasm_qcode", "number", ["string"], [name]);
    qcodeCache.set(name, v);
  }
  return v;
}

function pumpFrame() {
  if (!engine) return;
  const seq = engine._qemu_wasm_display_seq();
  if (seq === lastSeq) return;
  const w = engine._qemu_wasm_display_width();
  const h = engine._qemu_wasm_display_height();
  const ptr = engine._qemu_wasm_display_fb();
  if (!w || !h || !ptr) return;
  lastSeq = seq;

  // Copy out of QEMU's shared heap into a transferable RGBA frame. Neither
  // ImageData nor createImageBitmap is needed in the execution worker; the
  // receiving desktop renderer owns image import on both web and native.
  const pixels = new Uint8ClampedArray(w * h * 4);
  const heap = engine.HEAPU8; // re-read every frame — growth swaps the buffer
  const dst = new Uint32Array(pixels.buffer);
  const n = w * h;
  for (let i = 0, s = ptr; i < n; i++, s += 4) {
    dst[i] = (heap[s + 2] ?? 0) | ((heap[s + 1] ?? 0) << 8) | ((heap[s] ?? 0) << 16) | 0xff000000;
  }
  const resized = w !== lastW || h !== lastH;
  lastW = w;
  lastH = h;
  self.postMessage(
    { type: "frame", width: w, height: h, pixels, resized },
    { transfer: [pixels.buffer] },
  );
  if (!firstFrameSent) {
    firstFrameSent = true;
    // The guest has painted — the BootProgress seam's "loaded" moment.
    self.postMessage({ type: "download-progress", done: true });
  }
}

// ── net rings (the -netdev wasm seam; see vendor/qemu/wasm-display.patch) ──
// Guest→host: QEMU's iothread writes outbound ethernet frames into the tx
// ring; we poll head vs our tail, ship each frame to the host as a
// transferred "net-send", and publish the new tail. Host→guest: "net-recv"
// frames are written into the rx slot and published with rx_push; a QEMU
// timer drains them into the emulated NIC. Ring constants mirror net/wasm.c
// (256 slots — the modulo below MUST match).
const NET_RING_SLOTS = 256;

function pumpNet() {
  if (!engine) return;
  const head = engine._qemu_wasm_net_tx_head();
  if (head === netTxTail) return;
  const heap = engine.HEAPU8; // re-read per pump — growth swaps the buffer
  while (netTxTail !== head) {
    const len = engine._qemu_wasm_net_tx_len(netTxTail);
    const ptr = engine._qemu_wasm_net_tx_slot(netTxTail);
    const frame = new Uint8Array(len);
    frame.set(heap.subarray(ptr, ptr + len));
    self.postMessage({ type: "net-send", frame }, { transfer: [frame.buffer] });
    netTxTail = (netTxTail + 1) % NET_RING_SLOTS;
  }
  engine._qemu_wasm_net_tx_set_tail(netTxTail);
}

/** @param {Uint8Array} frame host→guest ethernet frame */
function netReceive(frame: Uint8Array) {
  if (!engine || engine._qemu_wasm_net_rx_full()) return; // drop under pressure
  const ptr = engine._qemu_wasm_net_rx_slot();
  engine.HEAPU8.set(frame, ptr);
  engine._qemu_wasm_net_rx_push(frame.byteLength);
}

// ── vsock rings (the virtio-vsock-wasm device seam; #644) ──────────────────
// Same two-ring shape as the net seam, but carrying RAW vsock packets (a
// 44-byte virtio_vsock_hdr + payload) instead of ethernet frames. The C device
// (hw/virtio/virtio-vsock-wasm.c) runs the guest's three vsock virtqueues and
// shuttles packets through these rings; the HOST runs the whole protocol (see
// vsock-mux.ts). Guest→host packets ship as "vsock-out"; host→guest packets
// arrive as "vsock-in". Only wired when the profile enables /Ctl-over-vsock.
let vsockTimer = 0;
let vsockTxTail = 0;

function pumpVsock() {
  if (!engine) return;
  const active = qemuVsockModule(engine);
  const head = active._qemu_wasm_vsock_tx_head();
  if (head === vsockTxTail) return;
  const heap = active.HEAPU8; // re-read per pump — growth swaps the buffer
  const slots = active._qemu_wasm_vsock_ring_slots();
  while (vsockTxTail !== head) {
    const len = active._qemu_wasm_vsock_tx_len(vsockTxTail);
    const ptr = active._qemu_wasm_vsock_tx_slot(vsockTxTail);
    const packet = new Uint8Array(len);
    packet.set(heap.subarray(ptr, ptr + len));
    self.postMessage({ type: "vsock-out", packet }, { transfer: [packet.buffer] });
    vsockTxTail = (vsockTxTail + 1) % slots;
  }
  active._qemu_wasm_vsock_tx_set_tail(vsockTxTail);
}

/** @param {Uint8Array} packet host→guest vsock packet */
function vsockReceive(packet: Uint8Array) {
  if (!engine) return;
  const active = qemuVsockModule(engine);
  if (active._qemu_wasm_vsock_rx_full()) return; // drop under pressure
  const ptr = active._qemu_wasm_vsock_rx_slot();
  active.HEAPU8.set(packet, ptr);
  active._qemu_wasm_vsock_rx_push(packet.byteLength);
}

// ── audio ring (the -audiodev wasm seam; audio/wasm.c, #727) ───────────────
// The engine's wasm audiodev writes the guest's mixed PCM (fixed s16 stereo
// 48 kHz via the audiodev opts) into one lock-free out ring. We drain
// [tail..head) each pump and ship the interleaved int16 frames to the host,
// which schedules them on the shared AudioContext. Frame-aligned so a stereo
// pair never splits across posts.
let audioRingSize = 0;
let audioChannels = 2;
let audioFreq = 48000;
// yore.machines.audioDebug (passed in init; see qemu-audio-bridge.ts): bytes
// drained and their peak, reported every 2 s with the ring's head and tail.
let audioDebugTimer = 0;
let audioPumped = 0;
let audioPeak = 0;

function pumpAudio() {
  if (!engine) return;
  const active = qemuAudioModule(engine);
  const head = active._qemu_wasm_audio_out_head();
  const tail = active._qemu_wasm_audio_out_tail();
  if (head === tail) return;
  const avail = (head - tail + audioRingSize) % audioRingSize;
  const frameBytes = audioChannels * 2; // s16
  const n = avail - (avail % frameBytes); // keep whole frames; rest waits
  if (n <= 0) return;
  const base = active._qemu_wasm_audio_out_buf();
  const heap = active.HEAPU8;
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = heap[base + ((tail + i) % audioRingSize)] ?? 0;
  active._qemu_wasm_audio_out_set_tail((tail + n) % audioRingSize);
  const pcm = new Int16Array(bytes.buffer, 0, n >> 1);
  if (audioDebugTimer) {
    audioPumped += n;
    for (let i = 0; i < pcm.length; i += 7)
      audioPeak = Math.max(audioPeak, Math.abs(pcm[i] ?? Number.NaN));
  }
  self.postMessage(
    { type: "audio", pcm, freq: audioFreq, channels: audioChannels },
    { transfer: [pcm.buffer] },
  );
}

// ── chardev rings (the -chardev wasm seam; chardev/char-wasm.c) ────────────
// Per-slot byte rings bridging a virtio-serial port to the host. The host
// picks the slots per boot (init's `chrSlots`): slot 0 is the
// qemu-guest-agent channel (org.qemu.guest_agent.0), the top slot is the
// human monitor when the Debug Console setting is on (MONITOR_CHR_SLOT in
// qemu-catalog.js). The host speaks the v86 serial-bridge message shape
// ("serial-out"/"serial-in", with `uart` ≡ the chardev slot here).
// Byte-wise copies are fine — agent/monitor traffic is tiny.
/** @type {number[]} */
let chrSlots: number[] = [];
// The HMP monitor chardev slot (init's `monitorSlot`) — insertCd/ejectCd feed
// `eject -f`/`change` into this ring so the human monitor executes them.
let monitorSlot = -1;
// Monotonic tools-CD filename. QEMU keeps the raw block file open while media
// is inserted, so we NEVER overwrite it in place — each insert writes a fresh
// /pack/toolscd-<n>.iso, points the drive at it, then unlinks the previous one.
let toolsCdSeq = 0;
let toolsCdPath = "";

function pumpChr() {
  if (!engine) return;
  for (const slot of chrSlots) {
    const head = engine._qemu_wasm_chr_out_head(slot);
    const tail = engine._qemu_wasm_chr_out_tail(slot);
    if (head === tail) continue;
    const base = engine._qemu_wasm_chr_out_buf(slot);
    const heap = engine.HEAPU8;
    const n = (head - tail + chrRingSize) % chrRingSize;
    const data = new Uint8Array(n);
    for (let i = 0; i < n; i++) data[i] = heap[base + ((tail + i) % chrRingSize)] ?? 0;
    engine._qemu_wasm_chr_out_set_tail(slot, head);
    if (slot === monitorSlot) noteMonitorOutput(data);
    self.postMessage({ type: "serial-out", uart: slot, data }, { transfer: [data.buffer] });
  }
}

/** @param {number} slot @param {Uint8Array} bytes host→guest serial bytes */
function chrReceive(slot: number, bytes: Uint8Array) {
  if (!engine || !chrRingSize) return false;
  const head = engine._qemu_wasm_chr_in_head(slot);
  const tail = engine._qemu_wasm_chr_in_tail(slot);
  const free = (tail + chrRingSize - head - 1) % chrRingSize;
  if (bytes.length > free) return false; // caller decides whether to retry/drop
  const base = engine._qemu_wasm_chr_in_buf(slot);
  const heap = engine.HEAPU8;
  for (let i = 0; i < bytes.length; i++) {
    heap[base + ((head + i) % chrRingSize)] = bytes[i] ?? 0;
  }
  engine._qemu_wasm_chr_in_set_head(slot, (head + bytes.length) % chrRingSize);
  return true;
}

// ── removable optical media (#641) ─────────────────────────────────────────
// The host has no QMP here — only the HMP monitor chardev — so media swaps go
// through the human monitor: write a newline-terminated command into its
// guest-bound ring and the monitor executes it (the echo + reply flow back out
// to the host's Debug Console, so the action is visible there). Commands are a
// few dozen bytes, well under the ring, so a single chrReceive delivers each.
const hmpEnc = new TextEncoder();
const hmpDec = new TextDecoder();
const HMP_WRITE_BACKOFF_MS = [0, 20, 50, 100, 200, 400];
const HMP_ACK_TIMEOUT_MS = 2500;
const HMP_ERROR_RE =
  /\b(error|could not|failed|locked|not found|no such|not inserted|no medium|no removable media)\b/i;
let mediaQueue = Promise.resolve();
const hmpWaiters = new Set<{ push(chunk: string): void }>();

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function hmpFailure(text: string, allowEmpty: boolean) {
  const lower = text.toLowerCase();
  if (allowEmpty && /(not inserted|no medium|no removable media|is empty)/i.test(lower)) return "";
  const line = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => HMP_ERROR_RE.test(s));
  return line || "";
}

function noteMonitorOutput(bytes: Uint8Array) {
  const text = hmpDec.decode(bytes, { stream: true });
  if (!text) return;
  for (const waiter of hmpWaiters) waiter.push(text);
}

function waitForMonitorReply(cmd: string, opts: { allowEmpty?: boolean } = {}) {
  const allowEmpty = !!opts.allowEmpty;
  let text = "";
  let seenEcho = false;
  let timer = 0;
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const waiter = {
    push(chunk: string) {
      text += chunk;
      if (!seenEcho) {
        const echoAt = text.indexOf(cmd);
        if (echoAt < 0) return;
        seenEcho = true;
        text = text.slice(echoAt + cmd.length);
      }
      const promptAt = text.indexOf("(qemu)");
      if (promptAt < 0) return;
      const reply = text.slice(0, promptAt);
      const failure = hmpFailure(reply, allowEmpty);
      cleanup();
      if (failure) reject(new Error(failure));
      else resolve();
    },
  };
  function cleanup() {
    clearTimeout(timer);
    hmpWaiters.delete(waiter);
  }
  timer = setTimeout(() => {
    cleanup();
    reject(new Error(`timed out waiting for QEMU monitor reply to "${cmd}"`));
  }, HMP_ACK_TIMEOUT_MS);
  hmpWaiters.add(waiter);
  return { promise, cancel: cleanup };
}

/** @param {string} cmd a single HMP command line (no trailing newline) */
async function monitorCmd(cmd: string, opts: { allowEmpty?: boolean } = {}) {
  if (monitorSlot < 0) throw new Error("QEMU monitor is unavailable");
  const bytes = hmpEnc.encode(cmd + "\n");
  for (const wait of HMP_WRITE_BACKOFF_MS) {
    if (wait) await delay(wait);
    const waiter = waitForMonitorReply(cmd, opts);
    if (chrReceive(monitorSlot, bytes)) {
      await waiter.promise;
      return;
    }
    waiter.cancel();
  }
  throw new Error(`QEMU monitor ring stayed full while sending "${cmd}"`);
}

/** Write an ISO into MEMFS and point the `toolscd` drive at it. Takes buffer
 *  ownership (transferred from the host). @param {ArrayBuffer} buf */
async function insertToolsCd(buf: ArrayBuffer) {
  if (!engine) throw new Error("QEMU is not running");
  await ejectToolsCd({ allowEmpty: true });
  const path = `/pack/toolscd-${String(++toolsCdSeq)}.iso`;
  engine.FS.writeFile(path, new Uint8Array(buf));
  // Wrap BEFORE HMP change so the open that follows uses our stream_ops.
  try {
    wrapDiskActivity(engine.FS.lookupPath(path).node, "cdrom", "toolscd");
  } catch {
    /* ignore */
  }
  // `change <drive> <file> <format>`: swap the medium in the empty `toolscd`
  // ATAPI drive. The guest sees an ATAPI media-change and mounts it (Windows
  // autoruns). format=raw skips QEMU's probe warning on the raw ISO.
  try {
    await monitorCmd(`change toolscd ${path} raw`);
    toolsCdPath = path;
  } catch (err) {
    try {
      engine.FS.unlink(path);
    } catch {}
    throw err;
  }
}

async function ejectToolsCd(opts: { allowEmpty?: boolean } = {}) {
  if (!engine) throw new Error("QEMU is not running");
  await monitorCmd("eject -f toolscd", opts);
  if (toolsCdPath) {
    try {
      engine.FS.unlink(toolsCdPath);
    } catch {}
    toolsCdPath = "";
  }
}

function enqueueMediaOp(id: number, op: () => Promise<void>) {
  const run = mediaQueue
    .catch(() => undefined)
    .then(async () => {
      try {
        await op();
        self.postMessage({ type: "media-result", id });
      } catch (err) {
        const message = errorText(err);
        self.postMessage({ type: "worker-log", message: "media op failed: " + message });
        self.postMessage({ type: "media-result", id, error: message });
      }
    });
  mediaQueue = run.catch(() => undefined);
}

// ── clipboard bridge (the qemu-vdagent hub ↔ browser; ui/wasm.c peer) ──────
// Guest→browser: poll clip_out_seq; on a bump, read the staged UTF-8 text and
// post "clip-out" (the host writes navigator.clipboard). Browser→guest: the
// host posts "clip-in" text; we write it into clip_in and enqueue CTL_CLIP_SET
// (the main-loop drain publishes it as our clipboard peer → vdagent → guest).
const clipDec = new TextDecoder();
const clipEnc = new TextEncoder();

function pumpClip() {
  if (!engine) return;
  const seq = engine._qemu_wasm_clip_out_seq();
  if (seq === clipOutSeq) return;
  clipOutSeq = seq;
  const len = engine._qemu_wasm_clip_out_len();
  if (!len) return;
  const ptr = engine._qemu_wasm_clip_out_buf();
  // HEAPU8 is a view over the engine's SharedArrayBuffer (PROXY_TO_PTHREAD +
  // shared wasm memory); TextDecoder.decode() rejects a shared-backed view, so
  // copy the staged bytes into a plain (non-shared) buffer first.
  const bytes = new Uint8Array(len);
  bytes.set(engine.HEAPU8.subarray(ptr, ptr + len));
  const text = clipDec.decode(bytes);
  self.postMessage({ type: "clip-out", text });
}

/** @param {string} text browser→guest clipboard text */
function clipSet(text: string) {
  if (!engine) return;
  const bytes = clipEnc.encode(text);
  const CLIP_MAX = 1 << 20;
  const n = Math.min(bytes.length, CLIP_MAX);
  const ptr = engine._qemu_wasm_clip_in_buf();
  engine.HEAPU8.set(bytes.subarray(0, n), ptr);
  engine._qemu_wasm_input(CTL_CLIP_SET, n, 0);
}

// ── sync disk-part fetch (sync→async bridge) ───────────────────────────────
// QEMU's block reads are SYNCHRONOUS, but the part fetch must send NO Referer
// (i.copy.sh 403s any request carrying one — the whole-fetch path uses
// fetch(no-referrer) for exactly this), and sync XHR can't set a referrer
// policy. So we bridge sync→async through a tiny classic fetch worker + a
// SharedArrayBuffer: the caller posts the URL and blocks on Atomics.wait while
// the fetch worker runs fetch(no-referrer) and writes the bytes into shared
// memory. pc is cross-origin isolated (SAB available), and FS reads run on the
// worker's main thread — where Atomics.wait is permitted (only the Window main
// thread forbids it). A separate worker is REQUIRED: an async fetch on THIS
// thread could never resolve while we block it.
//
// ctl = Int32Array[2]: [0] status (0 pending, 1 ok, 2 error), [1] byte length.
// The worker answers a "ping" with "ready" (the warmup handshake) and services
// disk requests over the SAB (no reply message — it uses Atomics.notify).
const DISK_FETCH_WORKER_SRC = `
self.onmessage = async (e: MessageEvent<WorkerMessage>) => {
  if (e.data === "ping") { self.postMessage("ready"); return; }
  const { url, ctl, data } = e.data;
  const c = new Int32Array(ctl);
  const d = new Uint8Array(data);
  try {
    const r = await fetch(url, { referrerPolicy: "no-referrer" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const buf = new Uint8Array(await r.arrayBuffer());
    d.set(buf.subarray(0, Math.min(buf.length, d.length)));
    Atomics.store(c, 1, buf.length);
    Atomics.store(c, 0, 1);
  } catch {
    Atomics.store(c, 0, 2);
  }
  Atomics.notify(c, 0);
};
`;
let diskWorker: Worker | null = null;

// Create + warm up the fetch worker EAGERLY (from the async boot path), before
// any blocking read. Critical: a worker created lazily and then blocked-on in
// the same synchronous turn never finishes starting up (its startup needs an
// event-loop turn the blocked thread can't give) → deadlock. Pre-warming with
// a ping/ready round trip guarantees it's alive and listening before the first
// synchronous read blocks this thread.
function warmDiskWorker() {
  if (diskWorker) return Promise.resolve();
  const w = new Worker(
    URL.createObjectURL(new Blob([DISK_FETCH_WORKER_SRC], { type: "text/javascript" })),
  );
  return new Promise<void>((resolve) => {
    w.onmessage = (e) => {
      if (e.data === "ready") {
        diskWorker = w;
        resolve();
      }
    };
    w.postMessage("ping");
  });
}

/** Fetch `url` into `data` (SAB-backed), blocking until it lands. Returns the
 *  byte length, or -1 on failure. The worker must already be warmed.
 *
 *  Each attempt is bracketed by "disk-fetch" trace posts — and the ordering
 *  is the forensic point: postMessage ENQUEUES synchronously, so the "start"
 *  event escapes to the host even when the Atomics.wait right after it never
 *  wakes (a stalled fetch parks this whole thread). A "start"/"retry" left
 *  open with no following message names the exact part URL the machine wedged
 *  on — the host's watchdog (qemu.js) turns that into a visible diagnosis. */
function diskFetchSync(
  url: string,
  ctl: Int32Array<SharedArrayBuffer>,
  data: Uint8Array<SharedArrayBuffer>,
) {
  if (!diskWorker) throw new Error("QEMU disk fetch worker has not warmed up");
  // One retry — a transient network blip shouldn't fault the guest's disk.
  for (let attempt = 0; attempt < 2; attempt++) {
    self.postMessage({ type: "disk-fetch", phase: attempt ? "retry" : "start", url });
    const t0 = Date.now();
    Atomics.store(ctl, 0, 0);
    diskWorker.postMessage({ url, ctl: ctl.buffer, data: data.buffer });
    Atomics.wait(ctl, 0, 0);
    if (Atomics.load(ctl, 0) === 1) {
      self.postMessage({ type: "disk-fetch", phase: "ok", url, ms: Date.now() - t0 });
      return Atomics.load(ctl, 1);
    }
  }
  self.postMessage({ type: "disk-fetch", phase: "error", url });
  return -1;
}

// ── disk-activity LEDs ─────────────────────────────────────────────────────
// Guest block I/O hits MEMFS stream_ops we own (or can wrap). Always
// shallow-copy ops — node.stream_ops for normal files is the SHARED
// MEMFS.ops_table.file.stream object; mutating in place would wrap BIOS too.
// Never pulse from disk-fetch (CDN part download, not guest I/O).

function mediaActivityKind(kind: string | undefined): "hdd" | "cdrom" | "floppy" {
  if (kind === "fda") return "floppy";
  if (kind === "cdrom") return "cdrom";
  return "hdd";
}

function wrapDiskActivity(
  node: QemuFileNode | null | undefined,
  kind: "hdd" | "cdrom" | "floppy",
  id?: string,
): void {
  if (!node || node._cbDiskAct) return;
  node._cbDiskAct = true;
  const ops = { ...node.stream_ops };
  const prevRead = ops.read;
  const prevWrite = ops.write;
  const fire = () => {
    self.postMessage({ type: "disk-activity", kind, id });
  };
  if (prevRead) {
    ops.read = (...args: Parameters<QemuRead>) => {
      const n = prevRead.apply(ops, args);
      if (n > 0) fire();
      return n;
    };
  }
  if (prevWrite) {
    ops.write = (...args: Parameters<QemuWrite>) => {
      const n = prevWrite.apply(ops, args);
      if (n > 0) fire();
      return n;
    };
  }
  node.stream_ops = ops;
  const c = node.contents;
  if (c && "get" in c && typeof c.get === "function") {
    const prevGet = c.get.bind(c);
    c.get = (idx: number) => {
      const v = prevGet(idx);
      if (v !== undefined) fire();
      return v;
    };
  }
}

function tryWrapPath(
  FS: QemuFs,
  path: string,
  kind: "hdd" | "cdrom" | "floppy",
  id?: string,
): void {
  try {
    wrapDiskActivity(FS.lookupPath(path).node, kind, id);
  } catch {
    /* file absent for this profile */
  }
}

// ── lazy part-streamed disk (media.lazy / writable HDA) ────────────────────
// A MEMFS file whose bytes are fetched on demand as fixed-size part files —
// the v86/copy.sh scheme: `<base>/<start>-<end><ext>` per chunk. Modeled on
// emscripten's FS.createLazyFile (length-bearing `contents` + overridden
// stream_ops), but parts-aware. When `writable` (HDA), guest writes COW into
// a dirty-block journal flushed to the VM's CBHD overlay on power-off — the
// shared base image stays pristine (no QEMU snapshot=on temp qcow2).
//
// The chunk cache + dirties live in THIS worker's JS heap (not the engine's
// 2.3 GB wasm memory), and grow only with chunks the guest actually touches.
//
// DOWNLOADED image (media.blob set — the machines image store, #605): every
// read is served synchronously from the disk-backed Blob via FileReaderSync
// on exact slices — no network, no fetch worker, no Atomics bridge.

/** @type {{ blockSize: number, dirties: Map<number, Uint8Array> } | null} */
let mediaJournal: { blockSize: number; dirties: Map<number, Uint8Array> } | null = null;

function createLazyPartsFile(
  FS: QemuFs,
  parent: string,
  name: string,
  {
    url,
    size,
    chunkSize,
    blob,
    writable,
    initialDirties,
  }: MediaConfig & { writable: boolean; initialDirties: Map<number, Uint8Array> | null },
) {
  const cs = chunkSize || QEMU_DEFAULT_BLOCK_SIZE;
  /** @type {Map<number, Uint8Array>} writable COW journal (full cs-sized blocks) */
  const dirties: Map<number, Uint8Array> = new Map();
  if (initialDirties) {
    for (const [idx, data] of initialDirties) {
      if (data instanceof Uint8Array && data.byteLength === cs) dirties.set(idx, data);
    }
  }
  if (writable) mediaJournal = { blockSize: cs, dirties };
  else mediaJournal = null;

  const readBaseSpan = (() => {
    if (blob) {
      const read = createQemuDiskReader();
      return (position: number, length: number) => read(blob.slice(position, position + length));
    }
    return null;
  })();

  // Network path state (only when no blob).
  let fetchChunk: ((index: number) => Uint8Array) | null = null;
  let prefetchAhead = (_from: number) => {};
  if (!blob) {
    const extMatch = url.match(/\.[^./]+$/);
    const ext = extMatch ? extMatch[0] : "";
    let base = url.slice(0, url.length - ext.length);
    if (!base.endsWith("/")) base += "-";
    const numChunks = Math.ceil(size / cs);
    /** @type {Map<number, Uint8Array>} */
    const cache: Map<number, Uint8Array> = new Map();
    /** @type {Set<number>} */
    const inflight: Set<number> = new Set();
    const ctl = new Int32Array(new SharedArrayBuffer(8));
    const staging = new Uint8Array(new SharedArrayBuffer(cs));
    const partUrlFor = (n: number) => {
      const start = n * cs;
      return `${base}${String(start)}-${String(start + cs)}${ext}`;
    };
    const fetchPart = (n: number) => {
      const partUrl = partUrlFor(n);
      const len = diskFetchSync(partUrl, ctl, staging);
      if (len < 0) {
        self.postMessage({ type: "disk-error", message: `disk fetch failed: ${partUrl}` });
        throw new Error(`lazy disk: ${partUrl}: fetch failed`);
      }
      return staging.slice(0, len);
    };
    const PREFETCH_AHEAD = 8;
    prefetchAhead = (from) => {
      for (let n = from + 1; n <= from + PREFETCH_AHEAD && n < numChunks; n++) {
        if (dirties.has(n) || cache.has(n) || inflight.has(n)) continue;
        inflight.add(n);
        fetch(partUrlFor(n), { referrerPolicy: "no-referrer" })
          .then((r) =>
            r.ok ? r.arrayBuffer() : Promise.reject(new Error("HTTP " + String(r.status))),
          )
          .then((buf) => {
            if (!dirties.has(n) && !cache.has(n)) cache.set(n, new Uint8Array(buf));
          })
          .catch(() => {})
          .finally(() => inflight.delete(n));
      }
    };
    fetchChunk = (n) => {
      let c = cache.get(n);
      if (!c) {
        c = fetchPart(n);
        cache.set(n, c);
      }
      return c;
    };
  }

  const loadBlobChunk = (n: number) => {
    const start = n * cs;
    const len = Math.min(cs, size - start);
    const out = new Uint8Array(cs);
    if (!readBaseSpan) throw new Error("QEMU downloaded-disk reads require a blob source");
    out.set(readBaseSpan(start, len), 0);
    return out;
  };

  const chunk = (n: number) => {
    const d = dirties.get(n);
    if (d) return d;
    // Network path: return the cached part reference (no copy on read).
    if (fetchChunk) return fetchChunk(n);
    return loadBlobChunk(n);
  };

  const ensureDirty = (n: number) => {
    let d = dirties.get(n);
    if (d) return d;
    // COW: copy base bytes into a fresh cs-sized block before mutating.
    if (fetchChunk) {
      const base = fetchChunk(n);
      d = new Uint8Array(cs);
      d.set(base.subarray(0, Math.min(cs, base.byteLength)), 0);
    } else {
      d = loadBlobChunk(n);
    }
    dirties.set(n, d);
    return d;
  };

  // Single-chunk memo for contents.get (mmap byte path).
  let memo: { index: number; bytes: Uint8Array } | null = null;
  const contents = {
    length: size,
    get(idx: number) {
      if (idx < 0 || idx >= size) return undefined;
      const n = (idx / cs) | 0;
      if (!memo || n !== memo.index) memo = { index: n, bytes: chunk(n) };
      return memo.bytes[idx % cs];
    },
  };
  const node = FS.createFile(parent, name, { isDevice: false }, true, writable);
  node.contents = contents;
  Object.defineProperties(node, {
    usedBytes: {
      get() {
        return size;
      },
    },
  });
  const stream_ops = { ...node.stream_ops };
  stream_ops.read = (_stream, buffer, offset, length, position) => {
    if (position >= size) return 0;
    const n = Math.min(size - position, length);
    let done = 0;
    while (done < n) {
      const p = position + done;
      const c = chunk((p / cs) | 0);
      const co = p % cs;
      const take = Math.min(n - done, cs - co);
      buffer.set(c.subarray(co, co + take), offset + done);
      done += take;
    }
    if (!blob) prefetchAhead(((position + n - 1) / cs) | 0);
    return n;
  };
  if (writable) {
    stream_ops.write = (_stream, buffer, offset, length, position) => {
      if (position >= size) return 0;
      const n = Math.min(size - position, length);
      let done = 0;
      while (done < n) {
        const p = position + done;
        const ci = (p / cs) | 0;
        const co = p % cs;
        const take = Math.min(n - done, cs - co);
        const d = ensureDirty(ci);
        d.set(buffer.subarray(offset + done, offset + done + take), co);
        memo = null; // invalidate mmap memo
        done += take;
      }
      return n;
    };
  }
  node.stream_ops = stream_ops;
}

async function boot(m: InitMessage) {
  // m.files maps asset name -> same-origin URL under vendor/qemu/ (resolved
  // by the host against its own module URL).
  const urls = new Map(Object.entries(m.files));

  // MEMFS payload (BIOS roms + kernel + disk image [+ saved state]) fetched
  // up front; written into /pack in preRun below.
  const packEntries: [string, Uint8Array][] = [];
  for (const name of m.pack) {
    const url = urls.get(name);
    if (!url) throw new Error(`QEMU pack URL is missing: ${name}`);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`fetch ${name}: ${String(resp.status)}`);
    packEntries.push([name, new Uint8Array(await resp.arrayBuffer())]);
  }
  // Derived x86 profiles boot a remote disk image. Whole-fetch non-HDA
  // (fda/cdrom) lands in MEMFS via writeFile. HDA — lazy or whole-fetch —
  // always uses createLazyPartsFile so guest writes journal into mediaJournal
  // (persisted as CBHD). Lazy (part-streamed) media skips the prefetch —
  // the MEMFS file is created as a lazy view in preRun.
  // no-referrer: the v86 image host (i.copy.sh) 403s any request carrying a
  // Referer, and a worker's fetches don't inherit the page's referrer meta.
  /** @type {Blob | null} whole-fetched HDA bytes for the lazy writable path */
  let wholeHdaBlob: Blob | null = null;
  if (m.media && !m.media.lazy && !m.media.blob) {
    const resp = await fetch(m.media.url, { referrerPolicy: "no-referrer" });
    if (!resp.ok) throw new Error(`fetch boot image: ${String(resp.status)}`);
    const fileName = m.media.url.split("/").pop();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    if (!resp.body) throw new TypeError("QEMU boot image response has no body");
    const reader = resp.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      self.postMessage({ type: "download-progress", loaded, total: m.media.size, fileName });
    }
    const image = new Uint8Array(loaded);
    let off = 0;
    for (const c of chunks) {
      image.set(c, off);
      off += c.byteLength;
    }
    if (m.media.kind === "hda") wholeHdaBlob = new Blob([image]);
    else packEntries.push(["media.img", image]);
  }
  const savedState = m.savedState ? new Uint8Array(m.savedState) : null;

  /** @type {Map<number, Uint8Array> | null} */
  let initialDirties: Map<number, Uint8Array> | null = null;
  if (m.diskOverlay && m.diskOverlay.byteLength) {
    try {
      const { blockSize, blocks } = unpackToQemuDirties(new Uint8Array(m.diskOverlay));
      initialDirties = new Map();
      for (const b of blocks) initialDirties.set(b.index, b.data);
      // Prefer the overlay's blockSize when the media didn't declare one.
      if (m.media && !m.media.chunkSize) m.media.chunkSize = blockSize;
    } catch (err) {
      self.postMessage({
        type: "worker-log",
        message: "disk overlay ignored: " + errorText(err),
      });
    }
  }

  // Warm the disk fetch worker before the engine can issue a (synchronous)
  // lazy-disk read — see warmDiskWorker's note on the deadlock this avoids.
  // A downloaded image (media.blob, #605) reads via FileReaderSync instead —
  // no fetch bridge to warm.
  const mediaBlob = m.media?.blob || wholeHdaBlob;
  const useLazyMedia = !!(m.media && (m.media.lazy || mediaBlob || m.media.kind === "hda"));
  if (useLazyMedia && m.media?.lazy && !mediaBlob) await warmDiskWorker();

  const engineUrl = urls.get(m.engineJs);
  if (!engineUrl) throw new Error(`QEMU engine URL is missing: ${m.engineJs}`);

  const config: QemuOptions = {
    arguments: m.args,
    // Pthread workers bootstrap themselves from the main script: the ES6
    // worker stub does a bare `import(urlOrBlob)`, so this MUST be a URL
    // string (a Blob would stringify to "[object Blob]").
    mainScriptUrlOrBlob: engineUrl,
    locateFile: (path) => {
      const file = urls.get(path) || path;
      // Emscripten passes this value straight to node:worker_threads.Worker.
      // Bun accepts a file URL object there, but rejects its string form.
      return path.endsWith(".worker.js") && file.startsWith("file:") ? new URL(file) : file;
    },
    print: (text) => {
      self.postMessage({ type: "worker-log", message: "stdout: " + text });
    },
    printErr: (text) => {
      self.postMessage({ type: "worker-log", message: text });
    },
    preRun: [
      (mod) => {
        const FS = mod.FS;
        FS.mkdir("/pack");
        for (const [name, bytes] of packEntries) {
          FS.writeFile("/pack/" + name, bytes);
        }
        if (useLazyMedia && m.media) {
          createLazyPartsFile(FS, "/pack", "media.img", {
            url: m.media.url,
            size: m.media.size,
            chunkSize: m.media.chunkSize || QEMU_DEFAULT_BLOCK_SIZE,
            blob: mediaBlob,
            writable: m.media.kind === "hda",
            initialDirties,
          });
        }
        if (savedState) {
          FS.writeFile("/state.bin", savedState);
        }
        // Activity LEDs: wrap boot medium + native rootfs. Never wrap BIOS /
        // kernel images (false HDD blinks). (snapshot=on /var/tmp hook dropped
        // — HDA writes go through the writable lazy journal now.)
        const bootKind = mediaActivityKind(m.media?.kind);
        tryWrapPath(FS, "/pack/media.img", bootKind, m.media ? "boot" : "root");
        for (const rf of ["rootfs.bin", "rootfs-aarch64.bin", "rootfs-riscv64.bin"]) {
          tryWrapPath(FS, "/pack/" + rf, "hdd", "root");
        }
      },
    ],
  };

  engine = await createQemu(engineUrl, config);
  frameTimer = setInterval(pumpFrame, 33);
  // Net pump runs tighter than the frame pump — a 33ms tx latency would gate
  // every TCP round trip; 4ms matches the C side's rx poll.
  if (m.net) netTimer = setInterval(pumpNet, 4);
  chrSlots = m.chrSlots || [];
  monitorSlot = typeof m.monitorSlot === "number" ? m.monitorSlot : -1;
  if (chrSlots.length) {
    chrRingSize = engine._qemu_wasm_chr_ring_size();
    chrTimer = setInterval(pumpChr, 10);
  }
  if (m.clip) {
    clipOutSeq = engine._qemu_wasm_clip_out_seq();
    clipTimer = setInterval(pumpClip, 250);
  }
  // Audio (#727): drain the PCM ring at ~20ms — each pump ships ~that much
  // audio, well under the ring's ~1.3s depth, keeping latency low without
  // spinning. The ring's format is fixed by the audiodev opts.
  if (m.audio) {
    const audio = qemuAudioModule(engine);
    audioRingSize = audio._qemu_wasm_audio_ring_size();
    audioFreq = audio._qemu_wasm_audio_out_freq() || 48000;
    audioChannels = audio._qemu_wasm_audio_out_channels() || 2;
    audioTimer = setInterval(pumpAudio, 20);
    if (m.audioDebug) {
      audioDebugTimer = setInterval(() => {
        if (!engine) return;
        self.postMessage({
          type: "worker-log",
          message:
            `[machines-audio qemu] ring head ${String(audio._qemu_wasm_audio_out_head())} ` +
            `tail ${String(audio._qemu_wasm_audio_out_tail())} of ${String(audioRingSize)}; ` +
            `pumped ${String(audioPumped)} bytes, peak ${String(audioPeak)} (${String(audioFreq)} Hz x${String(audioChannels)})`,
        });
        audioPeak = 0;
      }, 2000);
    }
  }
  // vsock /Ctl (#644): poll the tx ring on the same cadence as net — /Ctl is a
  // low-rate request/response channel, but a 33ms latency would gate every
  // round trip, so match the 4ms net poll.
  if (m.ctlVsock) vsockTimer = setInterval(pumpVsock, 4);
  self.postMessage({ type: "ready" });
}

async function saveState(id: number) {
  try {
    if (!engine) throw new Error("QEMU is not running");
    engine._qemu_wasm_input(CTL_SAVE, 0, 0);
    // Poll until the synchronous save lands (status exported by the patch;
    // the save itself runs inside one display-refresh tick). Cap at 60s.
    const deadline = Date.now() + 60_000;
    for (;;) {
      await new Promise((r) => setTimeout(r, 250));
      const st = engine._qemu_wasm_save_status();
      if (st === SAVE_DONE) break;
      if (st === SAVE_FAILED) throw new Error("migration failed");
      if (st === SAVE_IDLE) throw new Error("save did not start");
      if (Date.now() > deadline) throw new Error("save timed out");
    }
    // The C side stops the VM around the save and resumes it itself.
    const bytes = engine.FS.readFile("/state.bin");
    self.postMessage({ type: "save-result", id, buf: bytes.buffer }, { transfer: [bytes.buffer] });
  } catch (err) {
    self.postMessage({ type: "save-result", id, error: errorText(err) });
  }
}

self.onmessage = async (e: MessageEvent<WorkerMessage>) => {
  const m = e.data;
  switch (m.type) {
    case "init":
      try {
        await boot(m);
      } catch (err) {
        self.postMessage({ type: "error", message: errorText(err) });
      }
      break;
    case "key": {
      const v = qcode(m.name);
      if (v >= 0) engine?._qemu_wasm_input(INPUT_KEY, v, m.down ? 1 : 0);
      break;
    }
    case "mouse-delta":
      engine?._qemu_wasm_input(INPUT_MOUSE_REL, m.dx, m.dy);
      break;
    case "mouse-abs":
      engine?._qemu_wasm_input(INPUT_MOUSE_ABS, m.x, m.y);
      break;
    case "mouse-button":
      engine?._qemu_wasm_input(INPUT_MOUSE_BTN, m.mask, 0);
      break;
    case "mouse-wheel":
      engine?._qemu_wasm_input(INPUT_WHEEL, m.delta, 0);
      break;
    case "net-recv":
      netReceive(m.frame);
      break;
    case "vsock-in":
      vsockReceive(m.packet);
      break;
    case "serial-in":
      chrReceive(m.uart, m.data);
      break;
    case "insert-cd":
      enqueueMediaOp(m.id, () => insertToolsCd(m.data));
      break;
    case "eject-cd":
      enqueueMediaOp(m.id, () => ejectToolsCd());
      break;
    case "clip-in":
      clipSet(m.text);
      break;
    case "clip-owns":
      // Verification hook (browser→hub proof): does our peer own the hub's
      // clipboard selection now? Answered on the next tick so a just-enqueued
      // CTL_CLIP_SET has drained on the main loop first.
      setTimeout(() => {
        self.postMessage({ type: "clip-owns", id: m.id, owns: !!engine?._qemu_wasm_clip_owns() });
      }, 300);
      break;
    case "pause":
      engine?._qemu_wasm_input(CTL_PAUSE, 0, 0);
      break;
    case "resume":
      engine?._qemu_wasm_input(CTL_RESUME, 0, 0);
      break;
    case "reset":
      engine?._qemu_wasm_input(CTL_RESET, 0, 0);
      break;
    case "save":
      await saveState(m.id);
      break;
    case "save-disk": {
      try {
        if (!mediaJournal || mediaJournal.dirties.size === 0) {
          self.postMessage({ type: "save-disk-result", id: m.id, buf: new ArrayBuffer(0) });
          break;
        }
        const packed = packFromQemuDirties(mediaJournal.dirties, mediaJournal.blockSize);
        self.postMessage(
          { type: "save-disk-result", id: m.id, buf: packed.buffer },
          { transfer: [packed.buffer] },
        );
      } catch (err) {
        self.postMessage({
          type: "save-disk-result",
          id: m.id,
          error: errorText(err),
        });
      }
      break;
    }
    case "destroy":
      // Best-effort quiesce; the host terminates this worker right after,
      // which also kills the engine's nested pthread workers.
      if (frameTimer) clearInterval(frameTimer);
      frameTimer = 0;
      if (netTimer) clearInterval(netTimer);
      netTimer = 0;
      if (vsockTimer) clearInterval(vsockTimer);
      vsockTimer = 0;
      if (chrTimer) clearInterval(chrTimer);
      chrTimer = 0;
      if (clipTimer) clearInterval(clipTimer);
      clipTimer = 0;
      if (audioTimer) clearInterval(audioTimer);
      audioTimer = 0;
      if (audioDebugTimer) clearInterval(audioDebugTimer);
      audioDebugTimer = 0;
      try {
        engine?._qemu_wasm_input(CTL_PAUSE, 0, 0);
      } catch {}
      engine = null;
      self.postMessage({ type: "destroyed" });
      break;
  }
};
