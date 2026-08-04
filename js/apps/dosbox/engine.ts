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
// now stream straight through the servicer to YoreFS, and external changes
// evict the servicer's read-cache via a vfs.subscribe → invalidatePath wire.
//
// DOM-free: receives an EngineHost handle (sdk/platform/engine-host.ts) and
// delegates canvas operations through it. Input handling uses the El abstraction
// to avoid direct DOM type names.

import { ensureVfsDir } from "../../wasm-fs/index.ts";
import { createSab, createServicer } from "../../kernel/wasi/futex.ts";
import { vfsSyncBacking } from "../../sync-fs/vfs-backing.ts";
import { ensureAudio, getAudioCtx, getMasterGain } from "../../audio.ts";
import * as vfs from "../../vfs/index.ts";
import type { EngineHost } from "../../../sdk/platform/engine-host.ts";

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
  host: EngineHost;
  worker: Worker;
  canvasEl: unknown; // El handle (opaque)
  persistent: boolean;
  _cleanups: (() => void)[];
}

let instance: EngineInstance | null = null; // resolved after bootEngine()
let bootPromise: Promise<EngineInstance> | null = null; // in-flight boot, dedup'd

export function getInstance(): EngineInstance | null {
  return instance;
}

export interface BootEngineOptions {
  host: EngineHost;
  program?: DosProgram | null;
  onTitle?: (title: string) => void;
}

// Boot DOSBox with the given EngineHost. With no `program`, C:\ is the live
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

  bootPromise = (async () => {
    if (persistent) {
      await ensureVfsDir(DOS_DIR).catch((e: unknown) =>
        console.warn("[dosbox] /Home/Library/DOS ensure failed:", e),
      );
    }

    // Get canvas from host and transfer to worker
    const canvasEl = host.canvasEl();
    const offscreen = (canvasEl.raw as HTMLCanvasElement).transferControlToOffscreen();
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
    const playPCM = (sampleRate: number, channels: ArrayBufferView[]): void => {
      void ensureAudio();
      const ctx = getAudioCtx();
      if (!ctx) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      const frames = (channels[0] as unknown as { length: number } | undefined)?.length || 0;
      if (!frames) return;
      const buf = ctx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        buf.copyToChannel(channels[c] as any, c);
      }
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
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as {
        type: string;
        sampleRate?: number;
        channels?: ArrayBufferView[];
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
          if (m.text && onTitle) onTitle(m.text);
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
    worker.onerror = () => console.warn("[dosbox worker] error");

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
    const frac = (pointerData: { clientX: number; clientY: number }) => {
      const r = canvasEl.measure();
      return {
        fx: (pointerData.clientX - r.left) / r.width,
        fy: (pointerData.clientY - r.top) / r.height,
      };
    };
    const sendMouse = (
      kind: string,
      clientX: number,
      clientY: number,
      button: number,
      detail: number,
      ctrl: boolean,
      shift: boolean,
      alt: boolean,
      meta: boolean,
    ) => {
      const { fx, fy } = frac({ clientX, clientY });
      worker.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button: button ?? 0,
        buttons: buttonsMask(),
        detail,
        ctrl,
        shift,
        alt,
        meta,
      });
    };

    // Use El.on() for event handling instead of direct addEventListener
    cleanups.push(
      canvasEl.on("mousemove", (e: Event) => {
        const clientX = (e as unknown as { clientX: number }).clientX || 0;
        const clientY = (e as unknown as { clientY: number }).clientY || 0;
        const ctrlKey = (e as unknown as { ctrlKey: boolean }).ctrlKey || false;
        const shiftKey = (e as unknown as { shiftKey: boolean }).shiftKey || false;
        const altKey = (e as unknown as { altKey: boolean }).altKey || false;
        const metaKey = (e as unknown as { metaKey: boolean }).metaKey || false;
        sendMouse("mousemove", clientX, clientY, 0, 0, ctrlKey, shiftKey, altKey, metaKey);
      }),
    );

    cleanups.push(
      canvasEl.on("mousedown", (e: Event) => {
        const clientX = (e as unknown as { clientX: number }).clientX || 0;
        const clientY = (e as unknown as { clientY: number }).clientY || 0;
        const button = (e as unknown as { button: number }).button || 0;
        const detail = (e as unknown as { detail: number }).detail || 0;
        const ctrlKey = (e as unknown as { ctrlKey: boolean }).ctrlKey || false;
        const shiftKey = (e as unknown as { shiftKey: boolean }).shiftKey || false;
        const altKey = (e as unknown as { altKey: boolean }).altKey || false;
        const metaKey = (e as unknown as { metaKey: boolean }).metaKey || false;
        canvasEl.focus();
        if (button < 3) buttons[button] = true;
        sendMouse(
          "mousedown",
          clientX,
          clientY,
          button,
          detail,
          ctrlKey,
          shiftKey,
          altKey,
          metaKey,
        );
      }),
    );

    // Global mouseup (can fire outside canvas)
    const onUp = (e: Event) => {
      const button = (e as unknown as { button: number }).button || 0;
      const clientX = (e as unknown as { clientX: number }).clientX || 0;
      const clientY = (e as unknown as { clientY: number }).clientY || 0;
      const ctrlKey = (e as unknown as { ctrlKey: boolean }).ctrlKey || false;
      const shiftKey = (e as unknown as { shiftKey: boolean }).shiftKey || false;
      const altKey = (e as unknown as { altKey: boolean }).altKey || false;
      const metaKey = (e as unknown as { metaKey: boolean }).metaKey || false;
      if (button < 3) buttons[button] = false;
      sendMouse("mouseup", clientX, clientY, button, 0, ctrlKey, shiftKey, altKey, metaKey);
    };
    window.addEventListener("mouseup", onUp);
    cleanups.push(() => window.removeEventListener("mouseup", onUp));

    cleanups.push(
      canvasEl.on("wheel", (e: Event) => {
        e.preventDefault?.();
        const clientX = (e as unknown as { clientX: number }).clientX || 0;
        const clientY = (e as unknown as { clientY: number }).clientY || 0;
        const deltaY = (e as unknown as { deltaY: number }).deltaY || 0;
        const { fx, fy } = frac({ clientX, clientY });
        worker.postMessage({ type: "input", ev: "mouse", kind: "wheel", fx, fy, deltaY });
      }),
    );

    cleanups.push(
      canvasEl.on("contextmenu", (e: Event) => {
        e.preventDefault?.();
      }),
    );

    // Keyboard: global listener with focus check (capture phase)
    const canvasRoot = canvasEl.raw.getRootNode();
    const hasFocus = () => {
      const root = canvasRoot instanceof ShadowRoot ? canvasRoot : null;
      return canvasEl.raw.isConnected && (root ? root.activeElement === canvasEl.raw : true);
    };
    const sendKey = (
      kind: string,
      key: string,
      code: string,
      keyCode: number,
      location: number,
      repeat: boolean,
      ctrl: boolean,
      shift: boolean,
      alt: boolean,
      meta: boolean,
    ) => {
      if (!hasFocus()) return;
      worker.postMessage({
        type: "input",
        ev: "key",
        kind,
        key,
        code,
        keyCode,
        charCode: 0,
        location,
        repeat,
        ctrl,
        shift,
        alt,
        meta,
      });
    };

    const onKeyDown = (e: Event) => {
      const key = (e as unknown as { key: string }).key || "";
      const code = (e as unknown as { code: string }).code || "";
      const keyCode = (e as unknown as { keyCode: number }).keyCode || 0;
      const location = (e as unknown as { location: number }).location || 0;
      const repeat = (e as unknown as { repeat: boolean }).repeat || false;
      const ctrlKey = (e as unknown as { ctrlKey: boolean }).ctrlKey || false;
      const shiftKey = (e as unknown as { shiftKey: boolean }).shiftKey || false;
      const altKey = (e as unknown as { altKey: boolean }).altKey || false;
      const metaKey = (e as unknown as { metaKey: boolean }).metaKey || false;
      sendKey("keydown", key, code, keyCode, location, repeat, ctrlKey, shiftKey, altKey, metaKey);
      if (hasFocus()) e.preventDefault?.();
    };
    const onKeyUp = (e: Event) => {
      const key = (e as unknown as { key: string }).key || "";
      const code = (e as unknown as { code: string }).code || "";
      const keyCode = (e as unknown as { keyCode: number }).keyCode || 0;
      const location = (e as unknown as { location: number }).location || 0;
      const repeat = (e as unknown as { repeat: boolean }).repeat || false;
      const ctrlKey = (e as unknown as { ctrlKey: boolean }).ctrlKey || false;
      const shiftKey = (e as unknown as { shiftKey: boolean }).shiftKey || false;
      const altKey = (e as unknown as { altKey: boolean }).altKey || false;
      const metaKey = (e as unknown as { metaKey: boolean }).metaKey || false;
      sendKey("keyup", key, code, keyCode, location, repeat, ctrlKey, shiftKey, altKey, metaKey);
      if (hasFocus()) e.preventDefault?.();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    cleanups.push(() => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    });

    await ready;

    instance = {
      host,
      worker,
      canvasEl,
      persistent,
      _cleanups: cleanups,
    };

    // Focus the canvas so keyboard routes here; refocus on pointer activity.
    host.focus();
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
