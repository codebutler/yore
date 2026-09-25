import type {
  BoxedWineBootOptions,
  BoxedWineCanvasTransfer,
  BoxedWineInput,
  BoxedWineModule,
  BoxedWineWorkerHost,
} from "../../../../../sdk/platform/vendors/boxedwine-worker-host.ts";

// boxed-worker.ts — runs vendored BoxedWine (vendor/boxedwine/) OFF the main
// thread. Phase 0: framed single OffscreenCanvas (SkiFree / Wine6 FS).
//
// Protocol:
//   → { type:"boot", canvas, vendorBase, rootZip, rootZipBytes?, appZip?, program?, … }
//   → { type:"input", ev:"mouse"|"key", … }  (SDL inject — see ScummVM/Executor)
//   → { type:"debug-read-file", id, path } (diagnostic trace retrieval)
//   → { type:"quit" }
//   ← { type:"status"|"ready"|"log"|"fatal"|"exited"|"go"|"heartbeat" }

// This worker is CLASSIC: it importScripts() the vendored BoxedWine glue, which
// a module worker cannot do. A classic worker cannot contain a runtime `import`
// declaration either ("Cannot use import statement outside a module" — every
// BoxedWine launch blue-screened on that from #971 until this), so the ESM
// platform adapter is loaded dynamically, the way scummvm-worker.ts does it.
// Only `import type` may appear above: the transpiler erases it.
let host!: BoxedWineWorkerHost;
const hostReady: Promise<void> = import(
  new URL("../../../../../sdk/platform/vendors/boxedwine-worker-host.ts", self.location.href).href
).then(({ installBoxedWineWorkerHost }) => {
  host = installBoxedWineWorkerHost();
});
declare function importScripts(...urls: string[]): void;

interface BootMessage {
  readonly type: "boot";
  readonly canvas: BoxedWineCanvasTransfer;
  /** A compositing renderer shows the framed canvas, so drawn frames must be
   *  committed to it (`CanvasWorkerTransfer.displayPaced`). */
  readonly displayPaced?: boolean;
  readonly vendorBase: string;
  readonly rootZip?: string;
  readonly rootZipBytes?: Uint8Array;
  readonly appZip?: string;
  readonly appZipBytes?: Uint8Array;
  readonly program?: string;
  readonly programArgs?: string;
  readonly resolution?: string;
  readonly sound?: boolean;
  readonly wineDebug?: string;
  readonly wineDebugFile?: string;
  readonly traceWallStart?: number;
  readonly netSab?: SharedArrayBuffer;
  readonly netReadySab?: SharedArrayBuffer;
  readonly bwNetDebug?: boolean;
  readonly wmSab?: SharedArrayBuffer;
  readonly bwWmDebug?: boolean;
  readonly audioSab?: SharedArrayBuffer;
  readonly bwAudioDebug?: boolean;
  readonly hostSab?: SharedArrayBuffer;
  readonly overlaySab?: SharedArrayBuffer;
  readonly overlayHost?: string;
  readonly zDriveHost?: string;
}

interface InputMessage extends BoxedWineInput {
  readonly type: "input";
}
type WorkerMessage =
  | BootMessage
  | InputMessage
  | { readonly type: "debug-read-file"; readonly id: number; readonly path?: string }
  | { readonly type: "profile-control"; readonly id: number; readonly action: "start" | "stop" }
  | { readonly type: "quit" };

interface BoxedWineJitBatching {
  readonly compiledBlocks?: number;
  readonly browserModules?: number;
  readonly mapped?: number;
  readonly anonymous?: number;
  readonly rawBytes?: number;
  readonly mergedBytes?: number;
}

async function boot(msg: BootMessage): Promise<void> {
  // Framed guests (SDL display) draw into this canvas on the emulator's own
  // loop: commit only. Rootless guests never paint it — their pixels go through
  // /dev/yorewm to the rootless paint worker, which commits by itself.
  const canvas = host.canvas(
    msg.canvas,
    msg.displayPaced ? () => self.postMessage({ type: "frame" }) : undefined,
  );

  // Don't reveal the host window until the guest SDL surface / first yorewm
  // write. Never kill the launch on a blind timer — keep strace heartbeats
  // until ready or the user closes the window (#870).
  let readySent = false;
  let failed = false;
  let showingWindow = false;
  let launchStartedAt = Date.now();
  let launchProg = String(msg.program || "").trim() || "program";
  let launchTick: ReturnType<typeof setInterval> | null = null;
  let lastWineLine = "";
  const traceWallStart = Number(msg.traceWallStart) || Date.now();
  const activeProcesses = new Map<number, string>();
  let lastProcessEvent = "";
  let lastSlowSyscall = "";
  let lastCpuSample = "";
  let lastSyscallSummary = "";
  let jitBatching: BoxedWineJitBatching | null = null;

  const emitStrace = (
    side: string,
    op: string,
    args: string,
    result?: string,
    dt?: number,
  ): void => {
    self.postMessage({
      type: "strace",
      side: side || "worker",
      op: String(op || ""),
      args: args != null ? String(args) : "",
      result: result != null ? String(result) : undefined,
      dt: dt != null ? Number(dt) : undefined,
      elapsedMs: Math.max(0, Date.now() - traceWallStart),
      tWorker: Date.now(),
    });
  };

  // A launch can take minutes on some machines. Record enough state on every
  // heartbeat to distinguish slow guest execution, cold JIT compilation,
  // cache misses, memory pressure, and a worker event loop that did not get a
  // turn. This is deliberately always-on in the bounded strace ring: the slow
  // machine is usually not the developer machine, so opt-in-after-repro loses
  // the evidence we need (#859).
  let lastLaunchSampleAt = Date.now();
  let lastFreshCompiled = 0;
  let lastCacheHits = 0;
  let lastCacheMisses = 0;
  let lastCompiledBlocks = 0;
  let lastBrowserModules = 0;
  const launchTelemetry = (elapsedSec: number): void => {
    const now = Date.now();
    const stats = module.wasmJitStats;
    const fresh = Number(stats && stats.freshCompiled) || 0;
    const hits = Number(stats && stats.hits) || 0;
    const misses = Number(stats && stats.misses) || 0;
    const cache = module.wasmJitCache;
    const installed = module.wasmJitInstalledCache;
    const groups = module.wasmJitRuntimeGroups;
    // HEAPU8 is exported onto the classic worker global by Emscripten. Older
    // builds did not also attach it to Module, which made this report 0 MiB.
    const heap = host.heap();
    const sampleMs = now - lastLaunchSampleAt;
    const batching = module.yoreJitBatching || jitBatching;
    const compiledBlocks = Number(batching && batching.compiledBlocks) || 0;
    const browserModules = Number(batching && batching.browserModules) || 0;
    const processList = [...activeProcesses.values()].slice(-12);
    const args = [
      "elapsed=" + elapsedSec + "s",
      "sample=" + sampleMs + "ms",
      "jitModules=" + fresh + "(+" + (fresh - lastFreshCompiled) + ")",
      "jitBlocks=" + compiledBlocks + "(+" + (compiledBlocks - lastCompiledBlocks) + ")",
      "browserModules=" + browserModules + "(+" + (browserModules - lastBrowserModules) + ")",
      "cacheHit=" + hits + "(+" + (hits - lastCacheHits) + ")",
      "cacheMiss=" + misses + "(+" + (misses - lastCacheMisses) + ")",
      "cacheEntries=" + (cache && typeof cache.size === "number" ? cache.size : 0),
      "persistInstalled=" + (installed && typeof installed.size === "number" ? installed.size : 0),
      "groups=" + (groups && typeof groups.size === "number" ? groups.size : 0),
      "heapMiB=" + (heap && heap.buffer ? Math.round(heap.buffer.byteLength / 1048576) : 0),
      "activeProc=" + JSON.stringify(processList),
      "lastProc=" + JSON.stringify(lastProcessEvent.slice(0, 120)),
      "lastSlowSyscall=" + JSON.stringify(lastSlowSyscall.slice(0, 160)),
      "lastCpu=" + JSON.stringify(lastCpuSample.slice(0, 160)),
      "lastSyscalls=" + JSON.stringify(lastSyscallSummary.slice(0, 160)),
      "lastWine=" + JSON.stringify(lastWineLine.slice(0, 80)),
    ].join(" ");
    emitStrace("worker", "launch_sample", args, "waiting");
    lastLaunchSampleAt = now;
    lastFreshCompiled = fresh;
    lastCacheHits = hits;
    lastCacheMisses = misses;
    lastCompiledBlocks = compiledBlocks;
    lastBrowserModules = browserModules;
  };

  const clearLaunchTick = () => {
    if (launchTick != null) {
      self.clearInterval(launchTick);
      launchTick = null;
    }
  };

  const sendReady = (why: string): void => {
    if (readySent || failed) return;
    readySent = true;
    clearLaunchTick();
    emitStrace("worker", "ready", "why=" + (why || "show"), "ok");
    self.postMessage({ type: "status", message: "Ready" });
    self.postMessage({ type: "ready", why: why || "show" });
  };

  // strace heartbeat while waiting for first display / yorewm — never fail on a timer.
  const startLaunchTick = () => {
    launchStartedAt = Date.now();
    lastLaunchSampleAt = launchStartedAt;
    const stats = module.wasmJitStats;
    lastFreshCompiled = Number(stats && stats.freshCompiled) || 0;
    lastCacheHits = Number(stats && stats.hits) || 0;
    lastCacheMisses = Number(stats && stats.misses) || 0;
    const batching = module.yoreJitBatching || jitBatching;
    lastCompiledBlocks = Number(batching && batching.compiledBlocks) || 0;
    lastBrowserModules = Number(batching && batching.browserModules) || 0;
    clearLaunchTick();
    launchTick = self.setInterval(() => {
      if (readySent || failed || showingWindow) return;
      const sec = Math.round((Date.now() - launchStartedAt) / 1000);
      launchTelemetry(sec);
      const detail = lastWineLine ? " last_wine=" + JSON.stringify(lastWineLine.slice(0, 80)) : "";
      emitStrace("worker", "wait", "first_yorewm elapsed=" + sec + "s" + detail, "…");
      self.postMessage({
        type: "status",
        message:
          "Wine 11 session (x86 interpreter)… " +
          sec +
          "s — not " +
          launchProg +
          " yet (wineboot/services first)",
      });
    }, 5000);
  };

  const boxedBoot: BoxedWineBootOptions = {
    canvas,
    vendorBase: msg.vendorBase,
    rootZip: msg.rootZip || "boxedwine.zip",
    rootZipBytes: msg.rootZipBytes || null,
    appZip: msg.appZip || "",
    appZipBytes: msg.appZipBytes || null,
    program: msg.program || "",
    programArgs: msg.programArgs || "",
    resolution: msg.resolution || "800x600",
    sound: !!msg.sound,
    wineDebug: msg.wineDebug,
    wineDebugFile: msg.wineDebugFile,
    onStatus: (m) => self.postMessage({ type: "status", message: m }),
    onStrace: (op, args, result, dt) => emitStrace("worker", op, args, result, dt),
    onLog: (m: string) => {
      const t = String(m || "");
      self.postMessage({ type: "log", message: t });
      let match = /^\[YORE PROC\] (?:start|exec) pid=(\d+) ppid=(\d+) exe=(.*)$/.exec(t);
      if (match) {
        const pid = Number(match[1]);
        const exe = match[3].trim();
        activeProcesses.delete(pid);
        activeProcesses.set(pid, exe + "#" + pid);
        lastProcessEvent = t;
      } else {
        match = /^\[YORE PROC\] exit pid=(\d+) code=(\d+)$/.exec(t);
        if (match) {
          activeProcesses.delete(Number(match[1]));
          lastProcessEvent = t;
        } else if (/^\[YORE SYSCALL\] slow\b/.test(t)) {
          lastSlowSyscall = t;
        } else if (t.startsWith("[YORE CPU] ")) {
          lastCpuSample = t;
        } else if (t.startsWith("[YORE SYSCALLS] ")) {
          lastSyscallSummary = t;
        }
      }
      match =
        /^\[WASM JIT batching\] compiledBlocks=(\d+) browserModules=(\d+).*? mapped=(\d+) anonymous=(\d+) rawBytes=(\d+) mergedBytes=(\d+)/.exec(
          t,
        );
      if (match) {
        jitBatching = {
          compiledBlocks: Number(match[1]),
          browserModules: Number(match[2]),
          mapped: Number(match[3]),
          anonymous: Number(match[4]),
          rawBytes: Number(match[5]),
          mergedBytes: Number(match[6]),
        };
      }
      let status = "";
      if (/^Loaded .+ in \d+ ms/i.test(t) || /^Mounted .+ in \d+ ms/i.test(t)) {
        status = t.trim();
      } else if (/^Starting \.\.\./i.test(t)) {
        status = "Starting…";
      } else if (/^Launching\b/i.test(t)) {
        launchProg = String(msg.program || "").trim() || "program";
        status = "Launching " + launchProg + "…";
        startLaunchTick();
      } else if (/wineboot\.exe/i.test(t)) {
        status = "Wine session: wineboot…";
      } else if (/services\.exe/i.test(t)) {
        status = "Wine session: services…";
      } else if (/winedevice\.exe/i.test(t)) {
        status = "Wine session: winedevice…";
      } else if (/mirc\.exe/i.test(t) && /Loaded|files/i.test(t)) {
        status = "Loading mirc.exe…";
      } else if (/Showing Window/i.test(t)) {
        showingWindow = true;
        clearLaunchTick();
        emitStrace("worker", "showing_window", "", "ok");
        self.setTimeout(() => sendReady("showing-window"), 3000);
        return;
      }
      if (status) self.postMessage({ type: "status", message: status });
    },
  };
  host.installBoot(boxedBoot);
  const module: BoxedWineModule = host.module();

  // yore-net / yore-wm / yore-audio js-libraries read these off Module before any
  // guest syscall. SABs are optional only if the main driver omitted them.
  function applyYoreHooks(mod: BoxedWineModule): void {
    mod.bwStrace = (op, args, result, dt) => emitStrace("worker", op, args, result, dt);
    if (msg.netSab) {
      mod.bwNetSab = msg.netSab;
      mod.bwNetReadySab = msg.netReadySab;
      mod.bwNetOnGo = () => self.postMessage({ type: "go", drive: "net", t: Date.now() });
      mod.bwNetHeartbeat = () => self.postMessage({ type: "heartbeat" });
      if (msg.bwNetDebug) mod.bwNetDebug = true;
    }
    if (msg.wmSab) {
      mod.bwWmSab = msg.wmSab;
      mod.bwWmOnGo = () => {
        if (!showingWindow) {
          showingWindow = true;
          clearLaunchTick();
          emitStrace("worker", "yorewm_first", "go", "ok");
          self.setTimeout(() => sendReady("yorewm-write"), 1500);
        }
        self.postMessage({ type: "go", drive: "wm", t: Date.now() });
      };
      // POS/TITLE for published hwnds: copy to main without Atomics.wait.
      // Guest write() returns like a local USER call; host applies when it can.
      mod.bwWmPushWrite = (bytes: Uint8Array | ArrayBuffer) => {
        const source = new Uint8Array(bytes);
        const buf = new ArrayBuffer(source.byteLength);
        new Uint8Array(buf).set(source);
        self.postMessage({ type: "yorewm-async", bytes: buf }, { transfer: [buf] });
      };
      mod.bwWmHeartbeat = () => self.postMessage({ type: "heartbeat" });
      if (msg.bwWmDebug) mod.bwWmDebug = true;
    }
    if (msg.audioSab) {
      mod.bwAudioSab = msg.audioSab;
      mod.bwAudioOnGo = () => self.postMessage({ type: "go", drive: "audio", t: Date.now() });
      mod.bwAudioHeartbeat = () => self.postMessage({ type: "heartbeat" });
      if (msg.bwAudioDebug) mod.bwAudioDebug = true;
    }
    if (msg.hostSab) {
      mod.bwHostSab = msg.hostSab;
      mod.bwHostOnGo = () => self.postMessage({ type: "go", drive: "z", t: Date.now() });
    }
    if (msg.overlaySab) {
      mod.bwOverlaySab = msg.overlaySab;
      mod.bwOverlayOnGo = () => self.postMessage({ type: "go", drive: "overlay", t: Date.now() });
    }
    if (msg.overlayHost) mod.bwOverlayHost = msg.overlayHost;
    if (msg.zDriveHost) mod.bwZDriveHost = msg.zDriveHost;
  }
  applyYoreHooks(module);

  // Capture Wine stderr/stdout into strace with side=wine (printErr path).
  const prevEmit = emitStrace;
  const wineAwareEmit = (
    side: string,
    op: string,
    args: string,
    result?: string,
    dt?: number,
  ): void => {
    if (op === "wine" || op === "wine_err") {
      lastWineLine = String(args || "");
      prevEmit("wine", op === "wine_err" ? "wine_err" : "wine", args, result, dt);
      return;
    }
    prevEmit(side, op, args, result, dt);
  };
  // Rebind BoxedWineBoot.onStrace + Module.bwStrace to wine-aware emitter.
  boxedBoot.onStrace = (op, args, result, dt) => wineAwareEmit("worker", op, args, result, dt);

  emitStrace("worker", "boot_enter", "program=" + launchProg, "ok");
  emitStrace(
    "worker",
    "environment",
    "cores=" +
      (self.navigator && self.navigator.hardwareConcurrency
        ? self.navigator.hardwareConcurrency
        : 0) +
      " ua=" +
      JSON.stringify((self.navigator && self.navigator.userAgent) || "unknown"),
    "ok",
  );
  self.postMessage({ type: "status", message: "Loading BoxedWine…" });
  const tBoot = Date.now();
  importScripts(msg.vendorBase + "yore-boot.js");
  emitStrace("worker", "importScripts", "yore-boot.js", "ok", Date.now() - tBoot);
  applyYoreHooks(module);
  module.bwStrace = (op, args, result, dt) => wineAwareEmit("worker", op, args, result, dt);
  const tBw = Date.now();
  importScripts(msg.vendorBase + "boxedwine.js");
  emitStrace("worker", "importScripts", "boxedwine.js", "ok", Date.now() - tBw);
  startLaunchTick();
}

// Messages wait for the adapter, in order: `boot` arrives before it has loaded.
self.onmessage = (event: MessageEvent<WorkerMessage>): void => {
  void hostReady.then(
    () => handleMessage(event.data),
    (error) =>
      self.postMessage({
        type: "fatal",
        message: "BoxedWine worker host failed to load: " + String(error?.message ?? error),
      }),
  );
};

function handleMessage(message: WorkerMessage): void {
  if (message.type === "boot") {
    void boot(message).catch((error) => {
      self.postMessage({
        type: "fatal",
        message: error instanceof Error ? error.message : String(error),
      });
    });
  } else if (message.type === "input") {
    host.dispatchInput(message);
  } else if (message.type === "debug-read-file") {
    try {
      const source = host.readFile(String(message.path || ""));
      const copy = new ArrayBuffer(source.byteLength);
      new Uint8Array(copy).set(source);
      self.postMessage(
        { type: "debug-file", id: message.id, path: message.path, bytes: copy },
        { transfer: [copy] },
      );
    } catch (error) {
      self.postMessage({
        type: "debug-file",
        id: message.id,
        path: message.path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } else if (message.type === "profile-control") {
    try {
      host.profile(message.action);
      self.postMessage({ type: "profile-state", id: message.id, action: message.action });
    } catch (error) {
      self.postMessage({
        type: "profile-state",
        id: message.id,
        action: message.action,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } else if (message.type === "quit") {
    try {
      host.exit();
    } catch {
      // Best effort: the worker is about to close.
    }
    self.postMessage({ type: "exited", code: 0 });
    self.close();
  }
}
