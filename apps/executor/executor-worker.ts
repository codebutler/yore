// @ts-nocheck — vendored Emscripten glue is intentionally untyped. Its worker
// host compatibility surface lives in sdk/platform/vendors now.
/* eslint-disable */
import { installExecutorWorkerHost } from "../../sdk/platform/vendors/executor-worker-host.ts";
import { workerFramePublisher } from "../../sdk/lib/worker-frame-publisher.ts";
//
// executor-worker.ts — hosts the Executor engine module OFF the browser main
// thread, inside this dedicated Web Worker (the Executor leg of the sync-VFS
// substrate; see docs/vfs-sync-api-plan.md § Executor).
//
// Why a worker: Executor is a PROXY_TO_PTHREAD build, so emscripten proxies
// every FS syscall to the *instantiating* thread (the "main runtime thread").
// Instantiated on the page, that thread is the browser main thread — where
// Atomics.wait is illegal, so the emscripten FS can never block on the Yore
// VFS (which is why the pc_vfs C bridge intercepts libc symbols on the pthread
// instead, and why stdio streams slipped under it — #711). Instantiated HERE,
// the main runtime thread is this worker: Atomics.wait is legal, an FS.mount
// backend can service /mac synchronously against the desktop VFS, and the
// engine's proxied work (SDL blits, FS, IDBFS syncfs) stops competing with
// the desktop for the page main thread (.claude/rules/workers.md).
//
// The engine itself is unchanged: main() still runs on a pool pthread, the
// emulator/timer/SDL threads still exist, wasm memory is still a
// SharedArrayBuffer. Everything page-side (rootless compositor, the futex
// servicers, framed input listeners, audio playback, clipboard) reads/writes
// that SAB or talks to this worker over messages.
//
// Message protocol (page ⇄ worker):
//   →  { type:"boot", rootless, args, idbfsDir, env, mounts, vfsSab, canvas?, scrapText }
//        canvas: OffscreenCanvas, TRANSFERRED (framed mode only; frameless
//        uses an internal dummy — SDL's screen blit stays worker-side).
//        vfsSab: the mac-volume servicer's standalone futex ring (SHARED) —
//        this worker's VFSFS mounts block on it, the page services it.
//   →  { type:"servicers-ready" }   page mapped the MacTCP ring; releases main()
//   →  { type:"input", ev:"mouse"|"key", ... }   framed-mode input injection
//   →  { type:"scrap", text }       Yore clipboard mirror push (guest paste reads it)
//   →  { type:"quit" }              flush + terminate threads + close
//   ←  { type:"rings", sab, tcpRing }            preRun: map the MacTCP ring
//   ←  { type:"ready", sab, table, inputRing }   factory resolved (boot done)
//   ←  { type:"sab", sab }          wasm memory grew — fresh buffer for readers
//   ←  { type:"audio", sampleRate, bufferSize, channels }   PCM out (transfer)
//   ←  { type:"scrap-put", text }   guest copied TEXT
//   ←  { type:"exit" }              guest OS exited itself (ExitToShell)
//   ←  { type:"quit-done" }         teardown finished
//   ←  { type:"err"|"log"|"stderr", text }

const executorHost = installExecutorWorkerHost();

// ───────────────────────── engine lifecycle ──────────────────────────────────
let module = null;
let booted = false; // factory resolved (filters the PROXY_TO_PTHREAD stub exit)
let exited = false;
let syncTimer = null;
let sabTimer = null;
let servicersReady = null; // resolver for the rings handshake
let scrapText = ""; // Yore clipboard mirror (page pushes; guest paste reads)

function flush(m) {
  return new Promise((resolve) => m.FS.syncfs(false, () => resolve()));
}

// Write upstream's --appearance resource packs into the instance System
// Folder as AppleDouble pairs (`mac.rsrc` + `%mac.rsrc`, same for windows).
// Vendored under vendor/executor/appearance/ (`.ad` = the `%` resource-fork
// sidecar — git-friendlier than a literal `%` filename). Idempotent overwrite
// so pack refreshes land on the next boot.
async function seedAppearancePacks(FS, systemFolder) {
  const base = new URL("../../vendor/executor/appearance/", import.meta.url);
  try {
    FS.mkdirTree(systemFolder);
  } catch {
    /* already exists */
  }
  for (const name of ["mac.rsrc", "windows.rsrc"]) {
    const [dataRes, adRes] = await Promise.all([
      fetch(new URL(name, base)),
      fetch(new URL(name + ".ad", base)),
    ]);
    if (!dataRes.ok || !adRes.ok) {
      throw new Error(`appearance pack fetch failed for ${name}`);
    }
    const [data, ad] = await Promise.all([dataRes.arrayBuffer(), adRes.arrayBuffer()]);
    FS.writeFile(systemFolder + "/" + name, new Uint8Array(data));
    FS.writeFile(systemFolder + "/%" + name, new Uint8Array(ad));
  }
}

async function boot(msg) {
  scrapText = msg.scrapText || "";
  // Framed mode draws into the transferred canvas on the engine's own loop:
  // commit only, no frame callbacks. (Rootless mode blits on the main thread.)
  let publish: (() => void) | null = null;
  const canvas = executorHost.canvas(
    msg.canvas,
    msg.displayPaced
      ? () => {
          publish?.();
          self.postMessage({ type: "frame" });
        }
      : undefined,
  );
  publish = workerFramePublisher(msg, "canvas", canvas);

  // The sync-VFS substrate (Strategy A, docs/vfs-sync-api-plan.md): /mac and
  // /ext are REAL emscripten filesystems (VFSFS mounts) whose node_ops call a
  // futex SyncVfsClient. Every FS syscall — including the raw ones fopen /
  // boost streams compile down to — proxies to THIS thread (the main runtime
  // thread), blocks in Atomics.wait, and is answered by the page-side
  // mac-volume servicer over `msg.vfsSab`. This replaces the retired pc_vfs C
  // bridge (strong libc-symbol overrides), whose symbol-level interception is
  // exactly what stdio streams slipped under (#711).
  const [futex, vfsfs, factoryMod] = await Promise.all([
    import(new URL("../../sdk/system/kernel/futex.ts", import.meta.url).href),
    import(new URL("../../sdk/lib/emscripten-vfs-fs.ts", import.meta.url).href),
    import(new URL("../../vendor/executor/executor.mjs", import.meta.url).href),
  ]);
  const factory = factoryMod.default;

  // One futex client serves every mount; a per-mount wrapper turns VFSFS's
  // mount-relative paths back into the full guest paths ("/mac/...", "/ext/...")
  // the servicer's mount router dispatches on. The wake is a plain
  // Atomics.notify on the ring's turn slot — the servicer's waitAsync drain
  // parks there (mac-volume-servicer.ts "Wake protocol").
  const vfsCtrl = new Int32Array(msg.vfsSab, 0, 9 /* HEADER_SLOTS */);
  const vfsClient = new futex.SyncVfsClient(msg.vfsSab, {
    onGo: () => Atomics.notify(vfsCtrl, futex.I_TURN),
  });
  // localStorage["yore.executor.vfsDebug"]="1" (page-read, passed in the boot
  // msg) → narrate every VFSFS client round + its result/errno ([yore-vfs]
  // lines) — the successor of the retired C bridge's PC_VFS_DEBUG, kept
  // in-tree per the instrument-before-theorizing rule.
  const rawClient = msg.vfsDebug
    ? (() => {
        const wrapped = {};
        for (const op of ["stat", "list", "read", "write", "truncate", "mkdir", "remove", "move"]) {
          wrapped[op] = (...a) => {
            try {
              const r = vfsClient[op](...a);
              console.log(
                `[yore-vfs] ${op} ${a[0]} -> ${op === "stat" ? JSON.stringify(r) : op === "list" ? (r?.length ?? 0) + " items" : op === "read" ? (r?.length ?? 0) + "b" : "ok"}`,
              );
              return r;
            } catch (e) {
              console.warn(`[yore-vfs] ${op} ${a[0]} !! ${(e && (e.code || e.errno)) ?? e}`);
              throw e;
            }
          };
        }
        return wrapped;
      })()
    : vfsClient;
  const prefixedClient = (prefix) => {
    const full = (rel) => prefix + (rel === "/" ? "" : rel);
    return {
      stat: (p) => rawClient.stat(full(p)),
      list: (p) => rawClient.list(full(p)),
      read: (p, off, len) => rawClient.read(full(p), off, len),
      // Chunk under the ring's data capacity: a single guest write() can be
      // arbitrarily large, but one futex round carries at most `capacity`
      // bytes (SyncVfsClient.write throws EMSGSIZE over it).
      write: (p, off, bytes) => {
        const cap = Math.max(1, vfsClient.capacity);
        if (bytes.length <= cap) {
          rawClient.write(full(p), off, bytes);
          return;
        }
        for (let i = 0; i < bytes.length; i += cap)
          rawClient.write(full(p), off + i, bytes.subarray(i, Math.min(i + cap, bytes.length)));
      },
      truncate: (p, size) => rawClient.truncate(full(p), size),
      mkdir: (p) => rawClient.mkdir(full(p)),
      remove: (p) => rawClient.remove(full(p)),
      move: (s, d) => rawClient.move(full(s), full(d)),
    };
  };

  const idbfsDir = msg.idbfsDir;
  const config = {
    canvas,
    arguments: msg.args,
    preRun: [
      () => {
        const m = config;
        for (const [k, v] of Object.entries(msg.env || {})) m.ENV[k] = v;

        // Browser workers restore this directory from IDBFS. Native workers
        // mount it onto the existing host VFS ring below, so its writes are
        // already durable and need no IndexedDB or syncfs restore.
        m.FS.mkdir(idbfsDir);
        const seedAppearance = () => {
          // Seed --appearance packs (mac.rsrc / windows.rsrc). Upstream's
          // InitPaths only extracts System/Browser/Printer/godata.sav from
          // cmrc; the appearance overlays live in skel and aren't embedded.
          // Write them into the instance System Folder (AppleDouble pair)
          // before main() so ROMlib_set_appearance can open them. Vendored
          // under vendor/executor/appearance/ (see that README).
          m.addRunDependency("executor-appearance");
          const systemFolder = (msg.env && msg.env.SystemFolder) || idbfsDir + "/System Folder";
          seedAppearancePacks(m.FS, systemFolder)
            .catch((e) => console.warn("[executor-worker] appearance seed failed:", e))
            .finally(() => m.removeRunDependency("executor-appearance"));
        };
        if (!msg.nativeProfileDir) {
          m.FS.mount(m.FS.filesystems.IDBFS, {}, idbfsDir);
          m.addRunDependency("executor-idbfs");
          m.FS.syncfs(true, (err) => {
            if (err) console.warn("[executor-worker] IDBFS restore failed:", err);
            seedAppearance();
            m.removeRunDependency("executor-idbfs");
          });
        }

        // Mount /mac (+ the run-from-anywhere /ext) as live VFSFS views of the
        // desktop VFS. The page's servicer was created BEFORE this worker
        // spawned, so the mounts are serviceable the moment main()'s
        // MacVolumes scan touches them — no handshake needed for the FS.
        // errno: Executor's glue is emsdk 4.x, whose musl uses WASI errno
        // numbering (ENOENT=44) — translate sync-vfs's classic numbers or the
        // guest's first missing-file probe reads as EACCES and boost's
        // throwing is_regular_file overload kills the emulator pthread with
        // an uncaught filesystem_error (found via yore.executor.vfsDebug).
        for (const prefix of msg.mounts || []) {
          if (prefix !== idbfsDir) m.FS.mkdir(prefix);
          m.FS.mount(
            vfsfs.createVfsFs(m.FS, prefixedClient(prefix), { errno: vfsfs.wasiErrno }),
            {},
            prefix,
          );
        }
        if (msg.nativeProfileDir) seedAppearance();

        // The MacTCP futex ring still lives at a static address inside the
        // wasm SAB (mactcp_bridge.cpp, #711). The page maps it and stands up
        // the net servicer; hold the runtime on a run dependency until it
        // acks so the guest driver's first socket call can't beat it. (Static
        // C data sits well below the initial memory size, so the boot-time
        // SAB stays valid for the ring even after memory growth.)
        m.addRunDependency("yore-servicers");
        servicersReady = () => m.removeRunDependency("yore-servicers");
        self.postMessage({
          type: "rings",
          sab: m.HEAPU8.buffer,
          tcpRing: typeof m._yore_mactcp_ring === "function" ? m._yore_mactcp_ring() : 0,
        });
      },
    ],
    // Forward engine output through the same page-visible channel as worker
    // failures. Nested pthread console output is not visible to every browser
    // debugger; in particular that used to hide YORE_MACTCP_DEBUG traces.
    print: (text) => self.postMessage({ type: "log", text }),
    printErr: (text) => self.postMessage({ type: "stderr", text }),
    // Mac Scrap ↔ Yore clipboard bridge (#659). The SDL2 vdriver's putScrap/
    // getScrap call these via MAIN_THREAD_EM_ASM — on THIS thread now. Put
    // posts to the page (async is fine); Get must return synchronously, so it
    // reads the mirror the page pushes ({type:"scrap"}).
    pcPutScrap: (text) => {
      scrapText = text; // self-copy: keep the mirror coherent without a round-trip
      self.postMessage({ type: "scrap-put", text });
    },
    pcGetScrapText: () => scrapText,
    // Guest OS exited itself (Browser File ▸ Quit → ExitToShell). The patched
    // glue calls Module.onExit on any exit; the boot-time PROXY_TO_PTHREAD
    // stub exit fires DURING the factory call, before `booted` — filter it.
    onExit: () => {
      if (!booted || exited) return;
      exited = true;
      executorHost.stopAudio();
      self.postMessage({ type: "exit" });
    },
  };

  module = await factory(config);
  booted = true;

  // Periodic pref flush (cheap: IDBFS diffs mtimes).
  syncTimer = setInterval(() => {
    if (module && !exited) void flush(module);
  }, 30_000);

  // Memory-growth watch: wasm shared memory growth mints a NEW SharedArrayBuffer
  // object (the old one stays valid for its length but can't see new pages).
  // Page-side readers (the rootless compositor's window-buffer blits) need the
  // fresh buffer; the rings/table sit at static addresses and don't care.
  let lastSab = module.HEAPU8.buffer;
  sabTimer = setInterval(() => {
    if (!module) return;
    const b = module.HEAPU8.buffer;
    if (b !== lastSab) {
      lastSab = b;
      self.postMessage({ type: "sab", sab: b });
    }
  }, 1000);

  self.postMessage({
    type: "ready",
    sab: module.HEAPU8.buffer,
    table: module._yore_rootless_table(),
    inputRing: module._yore_rootless_ring(),
  });
}

async function quit() {
  const m = module;
  module = null;
  if (syncTimer !== null) clearInterval(syncTimer);
  if (sabTimer !== null) clearInterval(sabTimer);
  executorHost.stopAudio();
  if (m && !exited) {
    exited = true;
    try {
      await flush(m); // final pref persist before the threads die
    } catch (e) {
      console.warn("[executor-worker] final syncfs failed:", e);
    }
    try {
      m.SDL2?.audioContext?.close();
    } catch {}
    try {
      m.PThread?.terminateAllThreads?.();
    } catch (e) {
      console.warn("[executor-worker] terminateAllThreads:", e);
    }
  }
  self.postMessage({ type: "quit-done" });
  // Give the terminate a beat to settle, then die (kills any straggler
  // pthread workers with us).
  setTimeout(() => self.close(), 250);
}

self.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case "boot":
      boot(msg).catch((err) => {
        console.warn("[executor-worker] boot failed:", err);
        self.postMessage({ type: "err", text: "boot failed: " + ((err && err.stack) || err) });
      });
      break;
    case "servicers-ready":
      servicersReady?.();
      servicersReady = null;
      break;
    case "input":
      executorHost.dispatchInput(msg);
      break;
    case "scrap":
      scrapText = msg.text || "";
      break;
    case "quit":
      void quit();
      break;
  }
};
