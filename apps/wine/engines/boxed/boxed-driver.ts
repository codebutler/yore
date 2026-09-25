// boxed-driver.ts — main-thread shell for the BoxedWine worker.
// netSab + wmSab + audioSab → createSockServicer / createWmServicer /
// createAudioServicer → vnet / WineRootlessHost / sdk/platform/audio.ts.
// Guest wineyore.drv (Wine 11 FS) emits CREATE/FLUSH on /dev/yorewm; host adopts.

import type { WineBootInput, WineCallbacks, WineDriver } from "../../wine-common.ts";
import { Canvas, transparentColor, type Box } from "../../../../../sdk/gui/toolkit.ts";
import {
  createSockSab,
  createSockReadySab,
  createSockServicer,
  type NetBackend,
  type SockServicer,
} from "../../worker/winsock.ts";
import { onGlobalPointerStream, type PointerSample } from "../../../../../sdk/platform/input.ts";
import {
  createWmSab,
  createWmServicer,
  WM_HEADER_SLOTS,
  WM_I_TURN,
  WM_TURN_SERVICER,
  type WmServicer,
} from "./wm-servicer.ts";
import { startFreezeWatch } from "../../freeze-watch.ts";
import { createAudioSab, createAudioServicer, type AudioServicer } from "./audio-servicer.ts";
import { createWineRootlessHost, type WineRootlessHost } from "../../rootless-host.ts";
import { decodeYoreMessage, type DecodedYoreMessage } from "../../yorewm-abi.ts";
import { createBwStrace, installBwStraceGlobal } from "./bw-strace.ts";
import { wineDecorations } from "../../settings.ts";
import {
  boxedDriveMap,
  boxedMultiAllowed,
  boxedRootZipOverride,
  BOXED_MAX_CONCURRENT,
  ensureBoxedOverlay,
  ensureBoxedwineRootBytes,
} from "./mounts.ts";
import { createSab, createServicer } from "../../../../../sdk/system/kernel/futex.ts";
import { vfsSyncBacking } from "../../../../../sdk/lib/wasm-fs/internal/vfs-backing.ts";
import type * as VnetModule from "../../../../../sdk/system/vnet.ts";
import type * as SocketModule from "../../../../../sdk/net/socket.ts";
import { readLocalStorage } from "../../../../../sdk/platform/storage.ts";
import { createWorkerCanvas, postCanvasToWorker } from "../../../../../sdk/platform/canvas.ts";

type FsServicer = ReturnType<typeof createServicer>;

const VENDOR = new URL("../../../../../vendor/boxedwine/", import.meta.url).href;

/** Live BoxedWine instances (Phase 3 memory cap). */
let boxedLiveCount = 0;

interface BoxedWineDiagnostics {
  readFile(path?: string): Promise<Uint8Array>;
  profile(action: "start" | "stop"): Promise<void>;
}

// Automation imports these typed diagnostics directly. Keeping the active
// session in the module avoids publishing app callbacks on `window` merely so
// a browser test can reach them.
let activeDiagnostics: BoxedWineDiagnostics | null = null;

export function readBoxedWineDebugFile(path?: string): Promise<Uint8Array> {
  if (!activeDiagnostics) return Promise.reject(new Error("BoxedWine diagnostics are unavailable"));
  return activeDiagnostics.readFile(path);
}

export function controlBoxedWineProfile(action: "start" | "stop"): Promise<void> {
  if (!activeDiagnostics) return Promise.reject(new Error("BoxedWine diagnostics are unavailable"));
  return activeDiagnostics.profile(action);
}

/** Freeze watchdog: no heartbeat for this long while running → warn. */
const WATCHDOG_MS = 12_000;

export interface BoxedBootOpts {
  /**
   * Vendor basename for the root FS zip when skipping the package channel
   * (localStorage `yore.wine.boxedRootZip` or explicit override). Default boot
   * uses ensurePackageBlob("boxedwine-fs") → rootZipBytes instead.
   */
  rootZip?: string;
  /**
   * In-memory root FS zip (Wine 11 + wineyore). When set, yore-boot writes them
   * to MEMFS and skips the vendor fetch. Production fills this via
   * ensurePackageBlob; e2e may pass bytes directly.
   */
  rootZipBytes?: Uint8Array;
  /** App content zip mounted as C:\files (basename in MEMFS / fetch name). */
  appZip?: string;
  /**
   * Optional in-memory zip bytes (any PE launch). When set, yore-boot writes
   * them to MEMFS as `appZip` and skips the vendor fetch.
   */
  appZipBytes?: Uint8Array;
  /** Guest exe name inside the app zip / working dir. */
  program?: string;
  resolution?: string;
  /** Enable guest sound (PCM bridge). Default true when audio SAB is wired. */
  sound?: boolean;
  /** Instance key for overlay path (Phase 2 mounts). */
  instanceKey?: string;
  /** Must match the primary window mount (native vs managed). */
  decorations?: "native" | "managed";
}

function makeHostBackend(): NetBackend {
  let vnetSeam: Promise<typeof VnetModule> | null = null;
  let socketSeam: Promise<typeof SocketModule> | null = null;
  async function socketsReady() {
    vnetSeam ??= import("../../../../../sdk/system/vnet.ts");
    socketSeam ??= import("../../../../../sdk/net/socket.ts");
    const [vnet, sockets] = await Promise.all([vnetSeam, socketSeam]);
    // Ensure the LAN stack is up so hostConnect can hairpin to shell-server
    // (10.0.2.1 / localhost). WAN uplink is optional for LAN destinations.
    if (!vnet.isEnabled()) {
      await vnet.enable({ persist: false });
    }
    return sockets;
  }
  return {
    async connect(host, port) {
      return (await socketsReady()).hostConnect(host, port);
    },
    async udpConnect(host, port) {
      return (await socketsReady()).hostUdpConnect(host, port);
    },
  };
}

export function createBoxedWineDriver(
  hostWidget: Box,
  callbacks: WineCallbacks,
  bootOpts: BoxedBootOpts = {},
): WineDriver {
  const host = hostWidget;
  host.clearChildren();
  // Transparent host — a black fill showed as L-gutters around the rootless
  // canvas whenever the boot window size didn't match the guest HWND.
  host.relative().wFull().hFull().minH(0).bg(transparentColor()).clip();

  const canvas = new Canvas()
    .backing(800, 600)
    .display("block")
    .wFull()
    .hFull()
    .pixelated()
    .bg(transparentColor())
    .noOutline()
    .tabIndex(-1)
    .keepFocused();
  host.child(canvas);

  let worker: Worker | null = null;
  let running = false;
  /** Guest is driving /dev/yorewm (rootless) rather than the framed SDL display. */
  let rootlessGuest = false;
  let booted = false;
  let counted = false;
  let netServicer: SockServicer | null = null;
  let wmServicer: WmServicer | null = null;
  let stopFreezeWatch: (() => void) | null = null;
  let audioServicer: AudioServicer | null = null;
  let hostFsServicer: FsServicer | null = null;
  let overlayFsServicer: FsServicer | null = null;
  let rootless: WineRootlessHost | null = null;
  let guestAudioStop: (() => void) | null = null;
  let lastHeartbeat = 0;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let inputStatsTimer: ReturnType<typeof setInterval> | null = null;
  let nextDebugFileId = 1;
  const debugFileReads = new Map<
    number,
    { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void }
  >();
  const profileControls = new Map<
    number,
    { resolve: () => void; reject: (error: Error) => void }
  >();
  const diagnostics: BoxedWineDiagnostics = {
    readFile: (path = "/d_drive/wine-debug.log") =>
      new Promise<Uint8Array>((resolve, reject) => {
        if (!worker) {
          reject(new Error("BoxedWine worker is not running"));
          return;
        }
        const id = nextDebugFileId++;
        debugFileReads.set(id, { resolve, reject });
        worker.postMessage({ type: "debug-read-file", id, path });
      }),
    profile: (action) =>
      new Promise<void>((resolve, reject) => {
        if (!worker) {
          reject(new Error("BoxedWine worker is not running"));
          return;
        }
        const id = nextDebugFileId++;
        profileControls.set(id, { resolve, reject });
        worker.postMessage({ type: "profile-control", id, action });
      }),
  };
  const inputCleanups: (() => void)[] = [];
  /**
   * Per-bridge SAB round counts. EVERY host bridge (wm / net / audio / Z: /
   * overlay) parks the guest's single thread in a blocking Atomics.wait, so
   * "the guest is frozen" can mean it is stuck on ANY of them — the yorewm
   * counters alone can't tell "guest is computing" from "guest is blocked on
   * winsock". Counting `go` by drive here (one place, all bridges) is what
   * separates those: a long freeze with every counter flat is genuine guest
   * execution inside BoxedWine, not a host round-trip.
   */
  const goCounts: Record<string, number> = {
    wm: 0,
    net: 0,
    audio: 0,
    z: 0,
    overlay: 0,
  };

  /**
   * `localStorage["yore.wine.bwInputDebug"] = "1"` → print the /dev/yorewm round
   * counters every 2s alongside rootless-host's per-event lines. Flat `reads`
   * with a growing `queued` means the guest message loop never drains
   * host→guest INPUT (see .claude/rules/wine.md).
   */
  function startInputStats(): void {
    if (inputStatsTimer != null) return;
    if (readLocalStorage("yore.wine.bwInputDebug") !== "1") return;
    let prev = "";
    inputStatsTimer = setInterval(() => {
      const s = wmServicer?.stats();
      if (!s) return;
      const line =
        `[wine-input] yorewm writes=${s.writes} reads=${s.reads} (empty ${s.readsEmpty}) ` +
        `polls=${s.polls} delivered=${s.delivered} queued=${s.queued} ` +
        // Round cost: dispatch = host window/compositing work, gap =
        // guest-resume + postMessage + main-thread scheduling per round.
        // Both multiply by round count; see wm-servicer.ts's reply-first note.
        `dispatch=${s.dispatchMs | 0}ms service=${s.serviceMs | 0}ms gap=${s.gapMs | 0}ms ` +
        // All bridges, so a freeze can be attributed: flat everywhere = the
        // guest is executing, not waiting on us.
        `go[wm=${goCounts.wm} net=${goCounts.net} audio=${goCounts.audio} ` +
        `z=${goCounts.z} overlay=${goCounts.overlay}]`;
      if (line === prev) return;
      prev = line;
      console.log(line);
    }, 2000);
  }

  function stopInputStats(): void {
    if (inputStatsTimer != null) {
      clearInterval(inputStatsTimer);
      inputStatsTimer = null;
    }
  }

  function stopWatchdog(): void {
    if (watchdogTimer != null) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function teardown(): void {
    running = false;
    stopWatchdog();
    stopInputStats();
    while (inputCleanups.length) {
      try {
        inputCleanups.pop()?.();
      } catch {
        /* ignore */
      }
    }
    try {
      rootless?.dispose();
    } catch {
      /* ignore */
    }
    rootless = null;
    try {
      stopFreezeWatch?.();
    } catch {
      /* ignore */
    }
    stopFreezeWatch = null;
    try {
      wmServicer?.close();
    } catch {
      /* ignore */
    }
    wmServicer = null;
    try {
      audioServicer?.close();
    } catch {
      /* ignore */
    }
    audioServicer = null;
    try {
      guestAudioStop?.();
    } catch {
      /* ignore */
    }
    guestAudioStop = null;
    try {
      netServicer?.closeAll();
    } catch {
      /* ignore */
    }
    netServicer = null;
    hostFsServicer = null;
    overlayFsServicer = null;
    for (const pending of debugFileReads.values()) {
      pending.reject(new Error("BoxedWine stopped before diagnostic file was read"));
    }
    debugFileReads.clear();
    for (const pending of profileControls.values()) {
      pending.reject(new Error("BoxedWine stopped during guest profiling"));
    }
    profileControls.clear();
    if (activeDiagnostics === diagnostics) activeDiagnostics = null;
    if (worker) {
      try {
        worker.postMessage({ type: "quit" });
      } catch {
        /* ignore */
      }
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
      worker = null;
    }
    if (counted) {
      boxedLiveCount = Math.max(0, boxedLiveCount - 1);
      counted = false;
    }
  }

  /** Forward retained canvas events → Worker SDL inject. */
  function attachInput(w: Worker): void {
    let active = true;
    const buttons = [false, false, false];
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (sample: PointerSample) => {
      const r = canvas.measure();
      const wdt = r.width || 1;
      const hgt = r.height || 1;
      return {
        fx: Math.min(1, Math.max(0, (sample.clientX - r.left) / wdt)),
        fy: Math.min(1, Math.max(0, (sample.clientY - r.top) / hgt)),
      };
    };
    const sendMouse = (kind: string, sample: PointerSample, button?: number, deltaY = 0) => {
      if (!active || !running) return;
      // Once rootless owns the primary host, SDL canvas input is unused.
      if (canvas.lifecycle !== "mounted") return;
      const { fx, fy } = frac(sample);
      w.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button: button ?? 0,
        buttons: buttonsMask(),
        ctrl: sample.ctrl,
        shift: sample.shift,
        alt: sample.alt,
        meta: sample.meta,
        deltaY,
      });
    };
    canvas.onPointerStream({
      onMove: (sample) => sendMouse("mousemove", sample),
      onDown: (sample) => {
        canvas.focus();
        if (sample.button < 3) buttons[sample.button] = true;
        sendMouse("mousedown", sample, sample.button);
      },
      onContextMenu: (sample) => sample.preventDefault(),
    });
    canvas.onWheel((sample) => {
      if (!active || !running || canvas.lifecycle !== "mounted") {
        return { type: "prevent-default" };
      }
      const r = canvas.measure();
      const fx = Math.min(1, Math.max(0, (sample.clientX - r.left) / (r.width || 1)));
      const fy = Math.min(1, Math.max(0, (sample.clientY - r.top) / (r.height || 1)));
      w.postMessage({
        type: "input",
        ev: "mouse",
        kind: "wheel",
        fx,
        fy,
        button: 0,
        buttons: buttonsMask(),
        ctrl: sample.modifiers.ctrl,
        shift: sample.modifiers.shift,
        alt: sample.modifiers.alt,
        meta: sample.modifiers.meta,
        deltaY: sample.deltaY,
      });
      return { type: "prevent-default" };
    });
    const disposeUp = onGlobalPointerStream({
      family: "mouse",
      onUp: (sample) => {
        if (sample.button < 3) buttons[sample.button] = false;
        sendMouse("mouseup", sample, sample.button);
      },
    });

    canvas.onKeyEvent((sample) => {
      if (!active || !running) return;
      w.postMessage({
        type: "input",
        ev: "key",
        kind: sample.kind === "down" ? "keydown" : "keyup",
        key: sample.key,
        code: sample.code,
        keyCode: sample.keyCode,
        charCode: 0,
        location: sample.location,
        repeat: sample.repeat,
        ctrl: sample.modifiers.ctrl,
        shift: sample.modifiers.shift,
        alt: sample.modifiers.alt,
        meta: sample.modifiers.meta,
      });
      return { type: "prevent-default" };
    });
    inputCleanups.push(() => {
      active = false;
      disposeUp();
    });
  }

  async function boot(input: WineBootInput): Promise<void> {
    if (booted) return;
    booted = true;
    const programName = String(bootOpts.program || input.name || "program");
    const strace = createBwStrace();
    strace.begin("boxed:" + programName);
    const straceWallStart = Date.now();
    installBwStraceGlobal(strace);
    let lastPanelAt = 0;
    strace.onRec = (line) => {
      const now = performance.now();
      if (now - lastPanelAt < 100) return;
      lastPanelAt = now;
      callbacks.onStatus(line.trim());
    };
    strace.rec({ side: "main", op: "boot_start", args: "program=" + programName });
    callbacks.onStatus("Starting BoxedWine…");

    if (boxedLiveCount >= BOXED_MAX_CONCURRENT && !boxedMultiAllowed()) {
      const message =
        "Another BoxedWine session is already running (memory cap). " +
        'Close it first, or set localStorage["yore.wine.boxedAllowMulti"]="1".';
      callbacks.onStatus(message);
      callbacks.onFailed?.(message);
      throw new Error(message);
    }

    const program = bootOpts.program || input.name;
    const appZipBytes = bootOpts.appZipBytes;
    const appZip = bootOpts.appZip || (appZipBytes ? "app.zip" : "");
    if (!appZip || !program) {
      callbacks.onStatus("BoxedWine: missing app zip / program.");
      throw new Error("BoxedWine boot requires an app zip and program name.");
    }

    const drives = boxedDriveMap({
      instanceKey: bootOpts.instanceKey || program,
      exeDirHost: null,
    });
    try {
      await ensureBoxedOverlay(bootOpts.instanceKey || program);
    } catch (err) {
      console.warn("[boxedwine] overlay mkdir failed", err);
    }

    const netSab = createSockSab();
    const netReadySab = createSockReadySab();
    const bwNetDebug = readLocalStorage("yore.wine.bwNetDebug") === "1";
    netServicer = createSockServicer(netSab, makeHostBackend(), undefined, {
      sabWake: true,
      readySab: netReadySab,
      debug: bwNetDebug ? (message) => console.log(`[bw-vnet-host] ${message}`) : undefined,
    });

    const wmSab = createWmSab();
    let firstCreate = false;
    let firstFlush = false;
    const yoreKind = { create: 0, flush: 0, pos: 0, destroy: 0, other: 0 };
    let lastKindLog = 0;
    function maybeLogPcwmKinds() {
      const now = performance.now();
      if (now - lastKindLog < 2000) return;
      lastKindLog = now;
      const s = wmServicer?.stats();
      strace.rec({
        side: "main",
        op: "yorewm_counts",
        args:
          `CREATE=${yoreKind.create} POS=${yoreKind.pos} DESTROY=${yoreKind.destroy} ` +
          `FLUSH=${yoreKind.flush} other=${yoreKind.other} rounds=${s?.writes ?? 0}`,
        result: "ok",
      });
    }
    rootless = createWineRootlessHost({
      mode: bootOpts.decorations || wineDecorations(),
      onStatus: callbacks.onStatus,
      onAdopted: () => {
        running = true;
        lastHeartbeat = Date.now();
        strace.rec({ side: "main", op: "adopted", args: "program=" + program, result: "ok" });
        callbacks.onAdopted();
        callbacks.setTitle(program);
      },
      onHostToGuest: (bytes) => wmServicer?.pushHostToGuest(bytes),
      getPrimaryHost: () => host,
      getPrimaryWin: () => callbacks.getPrimaryWin?.() ?? null,
      onPaintTrace: (op, args, result, dt) => {
        strace.rec({
          side: "main",
          op,
          args: args ?? "",
          result,
          dt,
        });
      },
    });
    const pendingPos = new Map<number, DecodedYoreMessage>();
    let posRaf = 0;
    const onGuestWm = (msg: DecodedYoreMessage): void => {
      rootlessGuest = true;
      const t0 = performance.now();
      if (msg.type === "CREATE") {
        yoreKind.create++;
        if (!firstCreate) {
          firstCreate = true;
          const summary = `CREATE hwnd=0x${msg.hwnd.toString(16)} ${msg.w}x${msg.h} "${(msg.title || "").slice(0, 40)}"`;
          strace.rec({ side: "main", op: "yorewm_first_create", args: summary, result: "ok" });
        }
      } else if (msg.type === "SURFACE_FLUSH") {
        yoreKind.flush++;
        if (!firstFlush) {
          firstFlush = true;
          strace.rec({
            side: "main",
            op: "yorewm_first_flush",
            args: `FLUSH hwnd=0x${msg.hwnd.toString(16)} ${msg.w}x${msg.h}`,
            result: "ok",
          });
        }
      } else if (msg.type === "POS") yoreKind.pos++;
      else if (msg.type === "DESTROY") yoreKind.destroy++;
      else yoreKind.other++;
      rootless?.handleGuestMessage(msg);
      maybeLogPcwmKinds();
      const dt = performance.now() - t0;
      if (dt > 50) {
        strace.rec({
          side: "main",
          op: "service",
          args: "yorewm " + msg.type,
          result: "slow",
          dt,
        });
      }
    };
    const onGuestWmMaybeCoalesce = (msg: DecodedYoreMessage): void => {
      if (msg.type !== "POS") {
        onGuestWm(msg);
        return;
      }
      pendingPos.set(msg.hwnd, msg);
      if (posRaf) return;
      posRaf = requestAnimationFrame(() => {
        posRaf = 0;
        const batch = [...pendingPos.values()];
        pendingPos.clear();
        for (const m of batch) onGuestWm(m);
      });
    };
    wmServicer = createWmServicer(wmSab, onGuestWmMaybeCoalesce, { sabWake: true });
    // Objective freeze detection (#859) — off unless yore.wine.freezeWatch=1.
    // The turn word is read straight off the SAB so a stall can be blamed on
    // the host (guest parked waiting on us, counters flat) or the guest (never
    // asked) with no interpretation required. See freeze-watch.ts.
    {
      const wmCtrl = new Int32Array(wmSab, 0, WM_HEADER_SLOTS);
      stopFreezeWatch = startFreezeWatch({
        turnHeld: () => Atomics.load(wmCtrl, WM_I_TURN) === WM_TURN_SERVICER,
        counters: () => {
          const s = wmServicer?.stats();
          return { writes: s?.writes ?? 0, reads: s?.reads ?? 0, polls: s?.polls ?? 0 };
        },
      });
    }
    startInputStats();

    const audioSab = createAudioSab();
    const { createGuestAudioSink } =
      await import("../../../../../sdk/lib/linux/internal/guest-audio.ts");
    const guestAudio = createGuestAudioSink();
    guestAudioStop = () => guestAudio.stop();
    audioServicer = createAudioServicer(
      audioSab,
      { getSink: () => guestAudio.sink },
      { sabWake: true },
    );

    // Phase 2 SyncVfs SABs — Z: → /Home, overlay → per-instance Library path.
    // Guest Wine maps these once wineyore FS / yorevfs lands; host servicers are live.
    const vfs = await import("../../../../../sdk/system/files.ts");
    const hostSab = createSab();
    hostFsServicer = createServicer(hostSab, vfsSyncBacking(vfs, drives.zDriveHost));
    const overlaySab = createSab();
    overlayFsServicer = createServicer(overlaySab, vfsSyncBacking(vfs, drives.overlayHost));

    // Experiment flag (#859): hand the worker a DETACHED OffscreenCanvas
    // instead of the DOM canvas's transferred control. The transferred
    // placeholder couples main-thread compositing to a worker that blocks
    // for whole guest slices — suspected trigger of the 20-38s renderer
    // suspensions at window-reveal moments. Rootless guests never paint the
    // SDL canvas anyway (pixels arrive via /dev/yorewm).
    const canvasTransfer =
      readLocalStorage("yore.wine.boxedDetachedCanvas") === "1"
        ? createWorkerCanvas(800, 600)
        : canvas.transferToWorker(800, 600);
    worker = new Worker(new URL("./boxed-worker.ts", import.meta.url));
    attachInput(worker);
    lastHeartbeat = Date.now();
    watchdogTimer = setInterval(() => {
      if (!running) return;
      if (Date.now() - lastHeartbeat > WATCHDOG_MS) {
        callbacks.onStatus("BoxedWine: guest quiet (watchdog) — still waiting…");
        lastHeartbeat = Date.now(); // rate-limit the warn
      }
    }, 2000);

    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data || {};
      if (msg.type === "strace") {
        const side =
          msg.side === "wine" || msg.side === "main" || msg.side === "worker" ? msg.side : "worker";
        const args = String(msg.args || "");
        // Drop Wine module mapper spam even if someone enables +module — keeps
        // dump readable (strace of the interesting calls, not every section map).
        if (
          side === "wine" &&
          (/map_image_into_view|FindResourceExW|LoadResource|LdrGetDllFullName|LdrAddRefDll|LdrUnloadDll END/i.test(
            args,
          ) ||
            /section \.[a-z]+ at 0x/i.test(args) ||
            /YOREWM_CreateWindow hwnd/i.test(args) ||
            /\[WASM JIT (cache|merged profile|batching)\]/i.test(args))
        ) {
          /* skip */
        } else {
          strace.rec({
            // Worker messages can be delivered late when the page is stalled.
            // Preserve the worker's observation time instead of making a
            // burst of queued records look simultaneous on the main thread.
            t:
              Number.isFinite(Number(msg.elapsedMs)) && Number(msg.elapsedMs) >= 0
                ? Number(msg.elapsedMs)
                : undefined,
            side,
            op: String(msg.op || ""),
            args,
            result: msg.result != null ? String(msg.result) : undefined,
            dt: msg.dt != null ? Number(msg.dt) : undefined,
          });
        }
      } else if (msg.type === "debug-file") {
        const id = Number(msg.id);
        const pending = debugFileReads.get(id);
        if (!pending) return;
        debugFileReads.delete(id);
        if (msg.error) pending.reject(new Error(String(msg.error)));
        else if (msg.bytes instanceof ArrayBuffer) pending.resolve(new Uint8Array(msg.bytes));
        else pending.reject(new Error("BoxedWine returned an invalid diagnostic file"));
      } else if (msg.type === "profile-state") {
        const id = Number(msg.id);
        const pending = profileControls.get(id);
        if (!pending) return;
        profileControls.delete(id);
        if (msg.error) pending.reject(new Error(String(msg.error)));
        else pending.resolve();
      } else if (msg.type === "status") {
        // Prefer strace tail on the panel; still accept status when no recent rec.
        callbacks.onStatus(String(msg.message || ""));
      } else if (msg.type === "ready") {
        running = true;
        lastHeartbeat = Date.now();
        strace.rec({
          side: "main",
          op: "worker_ready",
          args: "why=" + String(msg.why || ""),
          result: "ok",
        });
        // Framed only — a rootless guest adopts through the rootless host's
        // own onAdopted, once a view actually owns this window's body.
        if (!rootlessGuest) {
          callbacks.onAdopted();
          callbacks.setTitle(program);
        }
        try {
          canvas.focus();
        } catch {
          /* ignore */
        }
      } else if (msg.type === "go") {
        const drive = String(msg.drive || "");
        if (drive in goCounts) goCounts[drive]!++;
        // Delivery lag: the worker stamps each go at post time. A late go means
        // the MAIN THREAD event loop was busy — the guest sat parked in its SAB
        // round the whole time (#859). Same clock domain, so the delta is real.
        const t = Number(msg.t) || 0;
        if (t) {
          const late = Date.now() - t;
          if (late > 250) console.warn(`[bw-go] LATE go drive=${drive} ${late}ms`);
          if (late > 250) {
            strace.rec({
              side: "main",
              op: "go_late",
              args: "drive=" + drive,
              result: "late",
              dt: late,
            });
          }
        }
        dispatchGo(drive);
      } else if (msg.type === "yorewm-async") {
        lastHeartbeat = Date.now();
        const raw = msg.bytes;
        if (!(raw instanceof ArrayBuffer)) return;
        const decoded = decodeYoreMessage(new Uint8Array(raw));
        if (decoded) onGuestWmMaybeCoalesce(decoded);
      } else if (msg.type === "frame") {
        // Only a canvas really transferred from the widget is a worker surface;
        // the detached-canvas debug mode has nothing on screen to commit.
        if (canvasTransfer.displayPaced) canvas.workerFrameCommitted();
      } else if (msg.type === "heartbeat") {
        lastHeartbeat = Date.now();
      } else if (msg.type === "fatal") {
        running = false;
        stopWatchdog();
        const message = String(msg.message || "BoxedWine crashed");
        strace.rec({ side: "main", op: "fatal", args: "", result: message });
        callbacks.onStatus("Fatal: " + message);
        if (callbacks.onFailed) callbacks.onFailed(message);
        else {
          // Fallback path only — a fatal with no onFailed handler means the
          // emulator died before any guest window existed, so this is a
          // centered screen modal by necessity.
          void import("../../../../../sdk/system/dialog.ts").then(({ alertDialog }) =>
            alertDialog(message, { title: "BoxedWine" }),
          );
        }
      } else if (msg.type === "exited") {
        running = false;
        stopWatchdog();
      }
    };

    function dispatchGo(drive: string): void {
      if (drive === "net") {
        void netServicer?.service().catch((err) => {
          console.error("[boxedwine] net servicer error", err);
        });
      } else if (drive === "wm") {
        try {
          wmServicer?.service();
        } catch (err) {
          console.error("[boxedwine] wm servicer error", err);
        }
      } else if (drive === "audio") {
        try {
          audioServicer?.service();
        } catch (err) {
          console.error("[boxedwine] audio servicer error", err);
        }
      } else if (drive === "z") {
        void hostFsServicer?.service().catch((err) => {
          console.error("[boxedwine] Z: SyncVfs error", err);
        });
      } else if (drive === "overlay") {
        void overlayFsServicer?.service().catch((err) => {
          console.error("[boxedwine] overlay SyncVfs error", err);
        });
      }
    }

    worker.onerror = (e) => {
      running = false;
      stopWatchdog();
      const message = "Worker error: " + (e.message || "unknown");
      callbacks.onStatus(message);
      callbacks.onFailed?.(message);
    };

    // PCM bridge is the shipping audio path — enable guest sound by default.
    const sound = bootOpts.sound !== false;

    // Root FS: package channel (R2 → Setup wizard → VFS) unless the caller
    // passed bytes or a vendor basename override (yore.wine.boxedRootZip).
    const vendorRoot = bootOpts.rootZip || boxedRootZipOverride();
    let rootZip = vendorRoot || "boxedwine.zip";
    let rootZipBytes: Uint8Array | null = bootOpts.rootZipBytes
      ? bootOpts.rootZipBytes.slice()
      : null;
    if (!rootZipBytes && !vendorRoot) {
      callbacks.onStatus("Installing BoxedWine Wine FS…");
      const tFs = performance.now();
      strace.rec({ side: "main", op: "fs_ensure", args: "boxedwine-fs", result: "start" });
      try {
        rootZipBytes = await ensureBoxedwineRootBytes();
        strace.rec({
          side: "main",
          op: "fs_ensure",
          args: "boxedwine-fs",
          result: "bytes=" + (rootZipBytes?.byteLength ?? 0),
          dt: performance.now() - tFs,
        });
      } catch (err) {
        const message =
          "BoxedWine Wine FS install failed: " + (err instanceof Error ? err.message : String(err));
        strace.rec({
          side: "main",
          op: "fs_ensure",
          args: "boxedwine-fs",
          result: "fail " + message,
          dt: performance.now() - tFs,
        });
        callbacks.onStatus(message);
        callbacks.onFailed?.(message);
        throw err instanceof Error ? err : new Error(message);
      }
    }

    const transfer: Transferable[] = [];
    let zipPayload: Uint8Array | null = null;
    if (appZipBytes) {
      // Copy into a fresh buffer so we can transfer without retaining SAB views.
      zipPayload = appZipBytes.slice();
      transfer.push(zipPayload.buffer);
    }
    if (rootZipBytes) {
      transfer.push(rootZipBytes.buffer);
    }

    boxedLiveCount += 1;
    counted = true;

    postCanvasToWorker(
      worker,
      canvasTransfer,
      {
        type: "boot",
        displayPaced: canvasTransfer.displayPaced,
        vendorBase: VENDOR,
        rootZip,
        rootZipBytes,
        appZip,
        appZipBytes: zipPayload,
        program,
        programArgs: input.args || "",
        resolution: bootOpts.resolution || "800x600",
        sound,
        netSab,
        netReadySab,
        wmSab,
        audioSab,
        hostSab,
        overlaySab,
        overlayHost: drives.overlayHost,
        zDriveHost: drives.zDriveHost,
        bwNetDebug,
        bwWmDebug: readLocalStorage("yore.wine.bwWmDebug") === "1",
        bwAudioDebug: readLocalStorage("yore.wine.bwAudioDebug") === "1",
        // WINEDEBUG: default -all (yore-boot). Opt in with yore.wine.wineDebug
        // (e.g. "+yorewm,+loaddll,+tid"). +loaddll on the ST interpreter is a
        // TRACE tax on every DLL wineboot loads — it is why a "tiny" app sat
        // in wineboot for minutes with the panel looking idle.
        wineDebug: readLocalStorage("yore.wine.wineDebug") || undefined,
        wineDebugFile: readLocalStorage("yore.wine.wineDebugFile") || undefined,
        // Date.now() is the shared clock across Window and Worker. The worker
        // uses this to timestamp diagnostics before postMessage delivery.
        traceWallStart: straceWallStart,
      },
      transfer,
    );
    strace.rec({
      side: "main",
      op: "worker_boot_post",
      args: "program=" + program + " root=" + rootZip,
      result: "ok",
    });

    // Intentionally diagnostic-only. Wine writes the full relay trace to its
    // worker-local MEMFS; automation retrieves one buffer after the measured
    // interval instead of paying a postMessage for every trace line.
    if (
      readLocalStorage("yore.wine.wineDebugFile") ||
      readLocalStorage("yore.wine.guestProfile") === "1"
    ) {
      activeDiagnostics = diagnostics;
    }
  }

  return {
    boot,
    requestClose(): boolean {
      teardown();
      return false;
    },
    teardown,
    isRunning: () => running,
  };
}
