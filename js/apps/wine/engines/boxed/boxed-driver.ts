// boxed-driver.ts — main-thread shell for the BoxedWine worker.
// netSab + wmSab + audioSab → createSockServicer / createWmServicer /
// createAudioServicer → vnet / WineRootlessHost / sdk/platform/audio.ts.
// Guest wineyore.drv (Wine 11 FS) emits CREATE/FLUSH on /dev/yorewm; host adopts.

import type { WineBootInput, WineCallbacks, WineDriver } from "../../wine-common.ts";
import type { Host } from "../../../../../sdk/platform/dom.ts";
import {
  createSockSab,
  createSockReadySab,
  createSockServicer,
  type NetBackend,
  type SockServicer,
} from "../../worker/winsock.ts";
import { installCanvasRefocus } from "../../../../wasm-canvas.ts";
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
import { createSab, createServicer } from "../../../../kernel/wasi/futex.ts";
import { vfsSyncBacking } from "../../../../sync-fs/vfs-backing.ts";
import type * as VnetModule from "../../../../vnet/index.ts";

type FsServicer = ReturnType<typeof createServicer>;

const VENDOR = new URL("../../../../../vendor/boxedwine/", import.meta.url).href;

/** Live BoxedWine instances (Phase 3 memory cap). */
let boxedLiveCount = 0;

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
  let seam: Promise<typeof VnetModule> | null = null;
  async function vnetReady() {
    seam ??= import("../../../../vnet/index.ts");
    const vnet = await seam;
    // Ensure the LAN stack is up so hostConnect can hairpin to shell-server
    // (10.0.2.1 / localhost). WAN uplink is optional for LAN destinations.
    if (!vnet.isEnabled()) {
      await vnet.enable({ persist: false });
    }
    return vnet;
  }
  return {
    async connect(host, port) {
      return (await vnetReady()).hostConnect(host, port);
    },
    async udpConnect(host, port) {
      return (await vnetReady()).hostUdpConnect(host, port);
    },
  };
}

export function createBoxedWineDriver(
  hostEl: Host,
  callbacks: WineCallbacks,
  bootOpts: BoxedBootOpts = {},
): WineDriver {
  const host = hostEl.node().raw;
  host.replaceChildren();
  // Transparent host — a black fill showed as L-gutters around the rootless
  // canvas whenever the boot window size didn't match the guest HWND.
  host.style.cssText =
    "position:relative;width:100%;height:100%;min-height:0;background:transparent;overflow:hidden;";

  const canvas = document.createElement("canvas");
  canvas.width = 800;
  canvas.height = 600;
  canvas.style.cssText =
    "display:block;width:100%;height:100%;image-rendering:pixelated;background:transparent;outline:0;";
  canvas.tabIndex = -1;
  canvas.oncontextmenu = (e) => e.preventDefault();
  host.appendChild(canvas);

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
    if (localStorage.getItem("yore.wine.bwInputDebug") !== "1") return;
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

  /** Forward DOM events on the placeholder canvas → Worker SDL inject. */
  function attachInput(w: Worker): void {
    installCanvasRefocus(canvas, { isLive: () => running });
    const buttons = [false, false, false];
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (ev: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      const wdt = r.width || 1;
      const hgt = r.height || 1;
      return {
        fx: Math.min(1, Math.max(0, (ev.clientX - r.left) / wdt)),
        fy: Math.min(1, Math.max(0, (ev.clientY - r.top) / hgt)),
      };
    };
    const sendMouse = (kind: string, ev: MouseEvent, button?: number) => {
      if (!running) return;
      // Once rootless owns the primary host, SDL canvas input is unused.
      if (!canvas.isConnected) return;
      const { fx, fy } = frac(ev);
      w.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button: button ?? 0,
        buttons: buttonsMask(),
        ctrl: ev.ctrlKey,
        shift: ev.shiftKey,
        alt: ev.altKey,
        meta: ev.metaKey,
        deltaY: kind === "wheel" ? (ev as WheelEvent).deltaY : 0,
      });
    };
    const onMove = (ev: MouseEvent) => sendMouse("mousemove", ev);
    const onDown = (ev: MouseEvent) => {
      canvas.focus({ preventScroll: true });
      if (ev.button < 3) buttons[ev.button] = true;
      sendMouse("mousedown", ev, ev.button);
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button < 3) buttons[ev.button] = false;
      sendMouse("mouseup", ev, ev.button);
    };
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      sendMouse("wheel", ev);
    };
    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    inputCleanups.push(() => {
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mousedown", onDown);
      window.removeEventListener("mouseup", onUp);
      canvas.removeEventListener("wheel", onWheel);
    });

    const canvasRoot = canvas.getRootNode() as ShadowRoot | Document;
    const hasFocus = () => canvas.isConnected && canvasRoot.activeElement === canvas;
    const sendKey = (kind: string, ev: KeyboardEvent) => {
      if (!running || !hasFocus()) return;
      ev.preventDefault();
      w.postMessage({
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
    inputCleanups.push(() => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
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
    const bwNetDebug = localStorage.getItem("yore.wine.bwNetDebug") === "1";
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
      getPrimaryHostEl: () => host,
      getPrimaryWin: () => (callbacks.getPrimaryWin?.() as HTMLElement | null) ?? null,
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
    const { createGuestAudioSink } = await import("../../../../linux/guest-audio.ts");
    const guestAudio = createGuestAudioSink();
    guestAudioStop = () => guestAudio.stop();
    audioServicer = createAudioServicer(
      audioSab,
      { getSink: () => guestAudio.sink },
      { sabWake: true },
    );

    // Phase 2 SyncVfs SABs — Z: → /Home, overlay → per-instance Library path.
    // Guest Wine maps these once wineyore FS / yorevfs lands; host servicers are live.
    const vfs = await import("../../../../vfs/index.ts");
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
    const offscreen =
      localStorage.getItem("yore.wine.boxedDetachedCanvas") === "1"
        ? new OffscreenCanvas(canvas.width, canvas.height)
        : canvas.transferControlToOffscreen();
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
          canvas.focus({ preventScroll: true });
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
          void import("../../../../dialog.ts").then(({ alertDialog }) =>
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

    const transfer: Transferable[] = [offscreen];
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

    worker.postMessage(
      {
        type: "boot",
        canvas: offscreen,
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
        bwWmDebug: localStorage.getItem("yore.wine.bwWmDebug") === "1",
        bwAudioDebug: localStorage.getItem("yore.wine.bwAudioDebug") === "1",
        // WINEDEBUG: default -all (yore-boot). Opt in with yore.wine.wineDebug
        // (e.g. "+yorewm,+loaddll,+tid"). +loaddll on the ST interpreter is a
        // TRACE tax on every DLL wineboot loads — it is why a "tiny" app sat
        // in wineboot for minutes with the panel looking idle.
        wineDebug: localStorage.getItem("yore.wine.wineDebug") || undefined,
        wineDebugFile: localStorage.getItem("yore.wine.wineDebugFile") || undefined,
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
      localStorage.getItem("yore.wine.wineDebugFile") ||
      localStorage.getItem("yore.wine.guestProfile") === "1"
    ) {
      const debugWindow = window as typeof window & {
        yoreWineDebugRead?: (path?: string) => Promise<Uint8Array>;
        yoreWineProfileStart?: () => Promise<void>;
        yoreWineProfileStop?: () => Promise<void>;
      };
      debugWindow.yoreWineDebugRead = (path = "/d_drive/wine-debug.log") =>
        new Promise<Uint8Array>((resolve, reject) => {
          if (!worker) {
            reject(new Error("BoxedWine worker is not running"));
            return;
          }
          const id = nextDebugFileId++;
          debugFileReads.set(id, { resolve, reject });
          worker.postMessage({ type: "debug-read-file", id, path });
        });
      const profileControl = (action: "start" | "stop") =>
        new Promise<void>((resolve, reject) => {
          if (!worker) {
            reject(new Error("BoxedWine worker is not running"));
            return;
          }
          const id = nextDebugFileId++;
          profileControls.set(id, { resolve, reject });
          worker.postMessage({ type: "profile-control", id, action });
        });
      debugWindow.yoreWineProfileStart = () => profileControl("start");
      debugWindow.yoreWineProfileStop = () => profileControl("stop");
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
