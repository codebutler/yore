// DOSBox engine host — runs the single-threaded `wdosbox` build OFF the main
// thread, inside a dedicated Web Worker (js/apps/dosbox/dosbox-worker.ts), the
// DOSBox leg of the sync-VFS substrate (#660). Same shape as ScummVM's host:
//   - transfers an OffscreenCanvas to the worker (SDL1 renders into it),
//   - forwards keyboard/mouse to the worker (DOM events don't fire in a worker),
//   - plays the PCM the worker ships out on a real main-thread AudioContext,
//     connected to the shared master gain so system volume/mute apply,
//   - for the persistent drive, runs a sync-VFS servicer: the worker's C:\ is a
//     live VFSFS view of /Home/Library/DOS (no bulk copy, no two-way mirror),
//   - owns lifecycle: teardown terminates the worker; relaunch spawns a fresh
//     one (the wasm can't be re-instantiated in place).
//
// This replaces the old main-thread `Dos(canvas,…)` boot + `createVfsMirror`
// two-way mirror (which can't cross the thread boundary): guest writes to C:\
// now stream straight through the servicer to pc's VFS, and external changes
// evict the servicer's read-cache via a vfs.subscribe → invalidatePath wire.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any` — see
// .claude/rules/gui-apps.md's ".hostEl() host + driver" seam. dosbox-window.ts
// imports this module's real exported types (DosProgram/EngineInstance).

import { ensureVfsDir } from "../../wasm-fs/index.ts";
import { WINDOW_SEL } from "../../window-manager/window-el.ts";
import { createSab, createServicer } from "../../kernel/wasi/futex.ts";
import { vfsSyncBacking } from "../../sync-fs/vfs-backing.ts";
import { ensureAudio, getAudioCtx, getMasterGain } from "../../audio.ts";
import * as vfs from "../../vfs/index.ts";

// The VFS folder that backs the persistent C: drive.
const DOS_DIR = "/Home/Library/DOS";
const WORKER_URL = new URL("./dosbox-worker.ts", import.meta.url);
// Repo-root base the worker fetches vendored assets against (3 dirs deep).
const BASE = new URL("../../../", import.meta.url).href;

/**
 * A program to boot onto a transient C: (no write-through), instead of the
 * persistent VFS-backed drive:
 *   { bytes, name, run? } → write bytes to C:\<name>, then run `run`.
 *   { zipBytes }          → extract a zip onto C:, land at C:\>.
 * Omit `program` entirely for the persistent /Home/Library/DOS mount.
 */
export type DosProgram =
  | { bytes: Uint8Array; name: string; run?: string }
  | { zipBytes: Uint8Array };

export interface EngineInstance {
  worker: Worker;
  canvas: HTMLCanvasElement;
  win: HTMLElement | null;
  persistent: boolean;
  _cleanups: (() => void)[];
}

let instance: EngineInstance | null = null; // resolved after bootEngine()
let bootPromise: Promise<EngineInstance> | null = null; // in-flight boot, dedup'd

export function getInstance(): EngineInstance | null {
  return instance;
}

export interface BootEngineOptions {
  canvas?: HTMLCanvasElement | null;
  program?: DosProgram | null;
  onTitle?: ((title: string) => void) | null;
}

// Boot DOSBox onto `canvas`. With no `program`, C:\ is the live VFS-backed
// persistent drive (/Home/Library/DOS); with a `program`, a transient in-memory
// C: holds just that file/zip. Dedup'd: concurrent callers share one boot.
export async function bootEngine({
  canvas = null,
  program = null,
  onTitle = null,
}: BootEngineOptions = {}): Promise<EngineInstance> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");
  const bootCanvas = canvas;
  const persistent = !program;

  bootPromise = (async () => {
    if (persistent) {
      await ensureVfsDir(DOS_DIR).catch((e: unknown) =>
        console.warn("[dosbox] /Home/Library/DOS ensure failed:", e),
      );
    }

    const offscreen = bootCanvas.transferControlToOffscreen();
    const worker = new Worker(WORKER_URL);
    const cleanups: (() => void)[] = [];

    // ── sync-VFS servicer for the persistent C: drive ─────────────────────────
    // The worker's VFSFS client blocks on Atomics.wait over this SAB; we service
    // each request against the async VFS (/Home/Library/DOS) and notify back.
    // Transient boots need no servicer (files live in MEMFS in the worker).
    let sab: SharedArrayBuffer | undefined;
    let servicer: { service: () => Promise<void> } | null = null;
    if (persistent) {
      sab = createSab();
      const backing = vfsSyncBacking(vfs, DOS_DIR);
      servicer = createServicer(sab, backing);
      // Evict the read-cache when /Home/Library/DOS changes under us (a file
      // dropped in Filer); the guest's own writes stay self-consistent.
      cleanups.push(
        vfs.subscribe(DOS_DIR, (e) => {
          if (e.path) backing.invalidatePath(e.path);
        }),
      );
    }

    // ── main-thread audio: schedule the worker's PCM gaplessly on master gain ──
    let nextAudioTime = 0;
    const playPCM = (sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void => {
      void ensureAudio();
      const ctx = getAudioCtx() as AudioContext | null;
      if (!ctx) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      const frames = channels[0]?.length || 0;
      if (!frames) return;
      const buf = ctx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c], c);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect((getMasterGain() as GainNode | null) ?? ctx.destination);
      const now = ctx.currentTime;
      if (nextAudioTime < now + 0.02) nextAudioTime = now + 0.06; // prime lookahead
      if (nextAudioTime > now + 0.5) return; // dropped if we ran far ahead
      src.start(nextAudioTime);
      nextAudioTime += frames / sampleRate;
    };

    // ── boot handshake ────────────────────────────────────────────────────────
    let bootResolve!: () => void;
    let bootReject!: (e: Error) => void;
    const ready = new Promise<void>((res, rej) => {
      bootResolve = res;
      bootReject = rej;
      setTimeout(() => rej(new Error("dosbox: worker never became ready")), 60_000);
    });
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as {
        type: string;
        sampleRate?: number;
        channels?: Float32Array<ArrayBuffer>[];
        text?: string;
      };
      switch (m.type) {
        case "go":
          void servicer?.service();
          break;
        case "ready":
          bootResolve();
          break;
        case "audio":
          if (m.sampleRate != null && m.channels) playPCM(m.sampleRate, m.channels);
          break;
        case "title":
          if (m.text) onTitle?.(m.text);
          break;
        case "exit":
          setTimeout(async () => {
            const { quitApp } = await import("../../app-registry.ts");
            quitApp("dosbox");
          }, 0);
          break;
        case "err":
          console.warn("[dosbox]", m.text);
          if (!instance) bootReject(new Error(m.text || "dosbox boot failed"));
          break;
        case "log":
          console.log("[dosbox]", m.text);
          break;
      }
    };
    worker.onerror = (ev: ErrorEvent) => console.warn("[dosbox worker]", ev.message);

    const bootMsg: Record<string, unknown> = { type: "boot", canvas: offscreen, base: BASE };
    if (persistent) bootMsg.sab = sab; // SHARED (not transferred)
    if (persistent) bootMsg.mount = true;
    if (program && "zipBytes" in program) bootMsg.program = { zipBytes: program.zipBytes };
    else if (program)
      bootMsg.program = { bytes: program.bytes, name: program.name, run: program.run };
    worker.postMessage(bootMsg, [offscreen]);

    // ── input forwarding: DOM events here → injected into SDL in the worker ────
    const buttons = [false, false, false]; // left, middle, right
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (ev: MouseEvent) => {
      const r = bootCanvas.getBoundingClientRect();
      return { fx: (ev.clientX - r.left) / r.width, fy: (ev.clientY - r.top) / r.height };
    };
    const sendMouse = (kind: string, ev: MouseEvent, button?: number) => {
      const { fx, fy } = frac(ev);
      worker.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button: button ?? 0,
        buttons: buttonsMask(),
        detail: (ev as MouseEvent & { detail?: number }).detail || 0,
        ctrl: ev.ctrlKey,
        shift: ev.shiftKey,
        alt: ev.altKey,
        meta: ev.metaKey,
      });
    };
    const onMove = (ev: MouseEvent) => sendMouse("mousemove", ev);
    const onDown = (ev: MouseEvent) => {
      bootCanvas.focus?.();
      if (ev.button < 3) buttons[ev.button] = true;
      sendMouse("mousedown", ev, ev.button);
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button < 3) buttons[ev.button] = false;
      sendMouse("mouseup", ev, ev.button);
    };
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const { fx, fy } = frac(ev);
      worker.postMessage({ type: "input", ev: "mouse", kind: "wheel", fx, fy, deltaY: ev.deltaY });
    };
    bootCanvas.addEventListener("mousemove", onMove);
    bootCanvas.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    bootCanvas.addEventListener("wheel", onWheel, { passive: false });
    const onCtx = (e: Event) => e.preventDefault();
    bootCanvas.addEventListener("contextmenu", onCtx);
    cleanups.push(() => {
      bootCanvas.removeEventListener("mousemove", onMove);
      bootCanvas.removeEventListener("mousedown", onDown);
      window.removeEventListener("mouseup", onUp);
      bootCanvas.removeEventListener("wheel", onWheel);
      bootCanvas.removeEventListener("contextmenu", onCtx);
    });

    // Keyboard: only while the DOSBox canvas holds focus inside its shadow root.
    const canvasRoot = bootCanvas.getRootNode() as ShadowRoot | Document;
    const hasFocus = () => bootCanvas.isConnected && canvasRoot.activeElement === bootCanvas;
    const sendKey = (kind: string, ev: KeyboardEvent) => {
      if (!hasFocus()) return;
      ev.preventDefault();
      worker.postMessage({
        type: "input",
        ev: "key",
        kind,
        key: ev.key,
        code: ev.code,
        keyCode: ev.keyCode,
        charCode: 0,
        location: ev.location,
        repeat: ev.repeat,
        ctrl: ev.ctrlKey,
        shift: ev.shiftKey,
        alt: ev.altKey,
        meta: ev.metaKey,
      });
    };
    const onKeyDown = (ev: KeyboardEvent) => sendKey("keydown", ev);
    const onKeyUp = (ev: KeyboardEvent) => sendKey("keyup", ev);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    cleanups.push(() => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    });

    await ready;

    const rootHost = "host" in canvasRoot ? (canvasRoot.host as Element | null) : null;
    const win = (rootHost || bootCanvas).closest?.(WINDOW_SEL) as HTMLElement | null;
    instance = {
      worker,
      canvas: bootCanvas,
      win,
      persistent,
      _cleanups: cleanups,
    };

    // Focus the canvas so keyboard routes here; refocus on pointer activity.
    bootCanvas.focus?.({ preventScroll: true });
    if (win) {
      const refocus = () => {
        if (bootCanvas.isConnected && canvasRoot.activeElement !== bootCanvas)
          bootCanvas.focus?.({ preventScroll: true });
      };
      win.addEventListener("pointerdown", refocus, true);
      cleanups.push(() => win.removeEventListener("pointerdown", refocus, true));
    }
    return instance;
  })().catch((err: unknown) => {
    bootPromise = null; // allow retry after a failed boot
    throw err;
  });

  return bootPromise;
}

// Ask DOSBox to drop its mounted-drive directory cache so externally added files
// become visible to DIR/open. Runs at the next C:\> prompt.
export function rescanDrive(): void {
  try {
    instance?.worker.postMessage({ type: "rescan" });
  } catch (e) {
    console.warn("[dosbox] rescan:", e);
  }
}

// Tear the emulator down so a later bootEngine() starts fresh: run cleanups
// (input listeners + servicer unsubscribe), ask the guest to exit, terminate.
export function shutdownEngine(): void {
  const inst = instance;
  instance = null;
  bootPromise = null;
  if (!inst) return;
  for (const fn of inst._cleanups) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  try {
    inst.worker.postMessage({ type: "quit" });
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    try {
      inst.worker.terminate();
    } catch {
      /* ignore */
    }
  }, 200);
}
