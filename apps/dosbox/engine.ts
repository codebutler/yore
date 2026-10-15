// DOSBox engine host — runs the single-threaded `wdosbox` build OFF the main
// thread, inside a dedicated Web Worker (apps/dosbox/dosbox-worker.ts), the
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
// now stream straight through the servicer to YoreFS, and external changes
// evict the servicer's read-cache via a vfs.subscribe → invalidatePath wire.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Canvas realization, focus/refocus, input routing, and
// OffscreenCanvas transfer live behind the retained Canvas capability. The
// only global input seam left here is mouse-up, so a drag released outside the
// canvas cannot leave a guest button stuck.

import { ensureVfsDir, vfsSyncBacking } from "../../sdk/lib/wasm-fs.ts";
import { createSab, createServicer } from "../../sdk/system/kernel/futex.ts";
import { ensureAudio, getAudioCtx, getMasterGain } from "../../sdk/platform/audio.ts";
import * as vfs from "../../sdk/system/files.ts";
import { onPointer } from "../../sdk/system/screen.ts";
import type { Dispose } from "../../sdk/platform/lifecycle.ts";
import type { Canvas } from "../../sdk/gui/toolkit.ts";
import { postCanvasToWorker } from "../../sdk/platform/canvas.ts";
import { BootCancelledError, createBootGate, type BootAttempt } from "../../sdk/lib/emscripten.ts";
import { commitCanvasWorkerFrame, transferCanvasToWorker } from "../../sdk/gui/canvas-surface.ts";

/** The pointer details a guest mouse event carries, from either the canvas
 *  or the page-wide release. */
interface MouseInfo {
  readonly clientX: number;
  readonly clientY: number;
  readonly detail: number;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

// The VFS folder that backs the persistent C: drive.
const DOS_DIR = "/Home/Library/DOS";
const WORKER_URL = new URL("./dosbox-worker.ts", import.meta.url);
// Repo-root base the worker fetches vendored assets against (3 dirs deep).
const BASE = new URL("../../", import.meta.url).href;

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
  host: Canvas;
  worker: Worker;
  persistent: boolean;
  _cleanups: Dispose[];
}

let instance: EngineInstance | null = null; // resolved after bootEngine()
let bootPromise: Promise<EngineInstance> | null = null; // in-flight boot, dedup'd
const bootGate = createBootGate("dosbox");

export function getInstance(): EngineInstance | null {
  return instance;
}

export interface BootEngineOptions {
  host: Canvas;
  program?: DosProgram | null;
  onTitle?: (title: string) => void;
}

// Boot DOSBox with the given retained Canvas. With no `program`, C:\ is the live
// VFS-backed persistent drive (/Home/Library/DOS); with a `program`, a
// transient in-memory C: holds just that file/zip. Dedup'd: concurrent
// callers share one boot.
export async function bootEngine({
  host,
  program = null,
  onTitle,
}: BootEngineOptions): Promise<EngineInstance> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  const persistent = !program;

  const token: BootAttempt = bootGate.begin();
  bootPromise = (async () => {
    if (persistent) {
      await ensureVfsDir(DOS_DIR).catch((e: unknown) =>
        console.warn("[dosbox] /Home/Library/DOS ensure failed:", e),
      );
    }
    bootGate.throwIfCancelled(token);

    // Canvas: hand the whole surface off to the worker. DOSBox's SDL1
    // backend renders directly into the transferred OffscreenCanvas — this
    // engine never draws a frame itself, so it needs the canvas only for
    // input coordinates/focus, not a 2d context.
    const transfer = transferCanvasToWorker(host, 640, 400);
    const worker = new Worker(WORKER_URL);
    const cleanups: Dispose[] = [];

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
      const dosWatch = vfs.watch(DOS_DIR, (e) => {
        if (e.path) backing.invalidatePath(e.path);
      });
      cleanups.push(() => dosWatch.cancel());
    }

    // ── main-thread audio: schedule the worker's PCM gaplessly on master gain ──
    // getAudioCtx/getMasterGain resolve through sdk/platform/audio.ts's loose
    // seam — this file never names AudioContext/GainNode (not nodom-legal; see
    // .claude/rules/workers.md's audio-type note).
    let nextAudioTime = 0;
    const playPCM = (sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void => {
      void ensureAudio();
      const ctx = getAudioCtx();
      if (!ctx) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      const frames = channels[0]?.length || 0;
      if (!frames) return;
      const buf = ctx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c], c);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = getMasterGain();
      src.connect(gain ?? ctx.destination);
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
    token.abort = () => {
      bootReject(new BootCancelledError("dosbox"));
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
      cleanups.length = 0;
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
    };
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
        case "frame":
          commitCanvasWorkerFrame(host);
          break;
        case "audio":
          if (m.sampleRate != null && m.channels) playPCM(m.sampleRate, m.channels);
          break;
        case "title":
          if (m.text && onTitle) onTitle(m.text);
          break;
        case "exit":
          setTimeout(async () => {
            const { quitApp } = await import("../../sdk/system/apps.ts");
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

    const bootMsg: Record<string, unknown> = {
      type: "boot",
      base: BASE,
      displayPaced: transfer.displayPaced,
    };
    if (persistent) bootMsg.sab = sab; // SHARED (not transferred)
    if (persistent) bootMsg.mount = true;
    if (program && "zipBytes" in program) bootMsg.program = { zipBytes: program.zipBytes };
    else if (program)
      bootMsg.program = { bytes: program.bytes, name: program.name, run: program.run };
    postCanvasToWorker(worker, transfer, bootMsg);

    // ── input forwarding: platform samples here → injected into SDL in the worker ──
    const buttons = [false, false, false]; // left, middle, right
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (clientX: number, clientY: number) => {
      const r = host.measure();
      return { fx: (clientX - r.left) / r.width, fy: (clientY - r.top) / r.height };
    };
    const sendMouse = (kind: string, p: MouseInfo, button?: number) => {
      const { fx, fy } = frac(p.clientX, p.clientY);
      worker.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button: button ?? 0,
        buttons: buttonsMask(),
        detail: p.detail,
        ctrl: p.ctrl,
        shift: p.shift,
        alt: p.alt,
        meta: p.meta,
      });
    };

    host.onPointer((p) => {
      const info = {
        clientX: p.clientX,
        clientY: p.clientY,
        detail: p.detail ?? 1,
        ...p.modifiers,
      };
      if (p.phase === "move") sendMouse("mousemove", info);
      else if (p.phase === "down") {
        host.focus();
        if (p.button < 3) buttons[p.button] = true;
        sendMouse("mousedown", info, p.button);
      }
    });

    // Global mouseup (can fire outside canvas).
    const releasePointer = new AbortController();
    onPointer(
      (p) => {
        if (p.phase !== "up") return;
        const button =
          p.button === "left" ? 0 : p.button === "middle" ? 1 : p.button === "right" ? 2 : -1;
        if (button < 0) return;
        buttons[button] = false;
        sendMouse(
          "mouseup",
          {
            clientX: p.x,
            clientY: p.y,
            detail: p.detail,
            ctrl: p.ctrl,
            shift: p.shift,
            alt: p.alt,
            meta: p.meta,
          },
          button,
        );
      },
      { signal: releasePointer.signal },
    );
    cleanups.push(() => releasePointer.abort());

    host.onWheel((w) => {
      const { fx, fy } = frac(w.clientX, w.clientY);
      worker.postMessage({
        type: "input",
        ev: "mouse",
        kind: "wheel",
        fx,
        fy,
        deltaY: w.deltaY,
        deltaMode: w.unit === "line" ? 1 : w.unit === "page" ? 2 : 0,
      });
      return { type: "prevent-default" };
    });

    // Keyboard events are delegated from the focused retained Canvas. The
    // keepFocused policy restores focus after window-chrome interaction.
    host.onKeyStroke((k) => {
      worker.postMessage({
        type: "input",
        ev: "key",
        kind: k.kind === "down" ? "keydown" : "keyup",
        key: k.key,
        code: k.code,
        keyCode: k.keyCode,
        charCode: 0,
        location: k.location,
        repeat: k.repeat,
        ctrl: k.ctrl,
        shift: k.shift,
        alt: k.alt,
        meta: k.meta,
      });
      return { type: "prevent-default" };
    });

    await ready;
    bootGate.throwIfCancelled(token);
    token.abort = null;

    instance = {
      host,
      worker,
      persistent,
      _cleanups: cleanups,
    };

    queueMicrotask(() => {
      if (!bootGate.isCurrent(token)) return;
      host.focus();
    });
    return instance;
  })().catch((err: unknown) => {
    // Only clear our own slot. A reboot can store a new promise before
    // this rejection microtask runs; wiping it would start a third boot.
    // A timeout / worker error still has abort set — cancel so the leftover
    // worker is torn down before the window releases the emulator slot.
    if (bootGate.isCurrent(token)) {
      bootGate.cancel();
      bootPromise = null;
    }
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
  bootGate.cancel();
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
