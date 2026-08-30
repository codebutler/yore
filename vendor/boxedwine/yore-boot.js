// yore-boot.js — Worker-safe BoxedWine embed shim (pc-authored, not upstream).
//
// Expects, before importScripts(this file) then importScripts("boxedwine.js"):
//
//   self.BoxedWineBoot = {
//     canvas: OffscreenCanvas | HTMLCanvasElement,
//     vendorBase: string,          // absolute URL ending in /
//     rootZip: string,             // e.g. "boxedwine.zip" (MEMFS basename)
//     rootZipBytes?: Uint8Array,   // optional — skip fetch (ensurePackageBlob path)
//     appZip?: string,             // e.g. "ski32.zip" (MEMFS basename / fetch name)
//     appZipBytes?: Uint8Array,    // optional — skip fetch; write straight to MEMFS
//     program?: string,            // e.g. "ski32.exe"
//     programArgs?: string,        // e.g. "-telnet 10.0.2.1" (appended after program)
//     resolution?: string,         // e.g. "800x600"
//     sound?: boolean,             // default false for spike
//     jitPersistence?: boolean,    // opt in only when a JIT cache is imported/recorded
//     onStatus?: (msg: string) => void,
//     onLog?: (msg: string) => void,
//   };
//
// Flow mirrors upstream boxedwine-shell.js initialSetup / getEmulatorParams,
// stripped of DOM UI, IDBFS, and drag-drop. Root zip is written into MEMFS from
// bytes (R2 package channel) or fetched from vendorBase; app zip is either
// fetched (vendored demos) or provided as bytes (any PE). The emulator reads
// them via -zip / -mount.

(function () {
  const boot = self.BoxedWineBoot || {};
  const base = boot.vendorBase || "";
  const rootZip = boot.rootZip || "boxedwine.zip";
  const rootZipBytes =
    boot.rootZipBytes instanceof Uint8Array
      ? boot.rootZipBytes
      : boot.rootZipBytes
        ? new Uint8Array(boot.rootZipBytes)
        : null;
  const appZip = boot.appZip || "";
  const appZipBytes =
    boot.appZipBytes instanceof Uint8Array
      ? boot.appZipBytes
      : boot.appZipBytes
        ? new Uint8Array(boot.appZipBytes)
        : null;
  const program = boot.program || "";
  const programArgs = boot.programArgs || "";
  const resolution = boot.resolution || "800x600";
  const sound = boot.sound === true;
  // App content mounts at the C: drive's REAL location, not the dosdevices
  // symlink (`dosdevices/c(_colon_).link` → `../drive_c`) that upstream's shell
  // uses. Wine maps a unix path back to a DOS path by matching the drive's
  // resolved device path, so launching from `…/dosdevices/c:/files` yields
  // `Z:\home\username\.wine\dosdevices\c:\files\…` — a path with a colon inside
  // a component, which NT reads as an alternate-data-stream separator, so every
  // CreateFile beneath it fails. Guests that resolve data files relative to
  // argv[0] / GetModuleFileName then can't find their own files (Comic Chat
  // asserts in bodycam.cpp loading ComicArt\Avatars\*.bmp). Mounting at
  // drive_c makes the same content addressable as plain `C:\files`.
  const appDir = "/home/username/.wine/drive_c/files";
  const ROOT = "/root";
  const logT0 = Date.now();
  let logLast = logT0;
  let cwBurst = 0;
  let cwLast = "";
  let cwFlushAt = 0;

  function stamp() {
    const now = Date.now();
    const abs = now - logT0;
    const d = now - logLast;
    logLast = now;
    return "+" + abs + "ms Δ" + d + "ms";
  }
  function status(msg) {
    try {
      boot.onStatus && boot.onStatus(String(msg));
    } catch (_) {}
  }
  function flushCreateWindowBurst() {
    if (!cwBurst) return;
    const n = cwBurst;
    const last = cwLast;
    cwBurst = 0;
    cwLast = "";
    const line = "YORE_CreateWindow x" + n + " last=" + last;
    try {
      boot.onLog && boot.onLog(line);
    } catch (_) {}
    console.log("[boxedwine " + stamp() + "]", line);
    strace("yore_create_burst", "n=" + n + " last=" + last, "ok");
  }
  function log(msg) {
    const s = String(msg);
    // Thousands of per-HWND CreateWindow TRACE lines freeze the page when
    // DevTools is open (and flood the strace ring). Coalesce: the burst IS
    // the signal, not each handle.
    if (/trace:yore:YORE_CreateWindow hwnd/.test(s)) {
      cwBurst++;
      const hm = /hwnd [0-9a-fxA-F]+/.exec(s);
      if (hm) cwLast = hm[0];
      const now = Date.now();
      if (now - cwFlushAt >= 250) {
        cwFlushAt = now;
        flushCreateWindowBurst();
      }
      return;
    }
    flushCreateWindowBurst();
    try {
      boot.onLog && boot.onLog(s);
    } catch (_) {}
    console.log("[boxedwine " + stamp() + "]", s);
  }
  function strace(op, args, result, dt) {
    try {
      boot.onStrace && boot.onStrace(op, args, result, dt);
    } catch (_) {}
  }

  async function fetchBytes(name) {
    // Same-origin static asset under vendor/boxedwine/ (yore-boot vendorBase),
    // not a remote CDN — Worker has no FS access so we HTTP-GET into MEMFS.
    const url = base + name;
    status("Loading " + name + "…");
    const t0 = Date.now();
    strace("fetch", "name=" + name, "start");
    const res = await fetch(url);
    if (!res.ok) {
      strace("fetch", "name=" + name, "HTTP " + res.status, Date.now() - t0);
      throw new Error("fetch " + name + ": HTTP " + res.status);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    strace("fetch", "name=" + name, "bytes=" + buf.byteLength, Date.now() - t0);
    return buf;
  }

  function createFile(name, buf) {
    // Upstream shell drops zips at MEMFS "/"; -zip / -mount take the basename.
    FS.createDataFile("/", name, buf, true, true);
    log("File created: /" + name);
    strace("memfs_write", "path=/" + name, "bytes=" + (buf ? buf.byteLength : 0));
  }

  function buildArgs() {
    // Launch is slow because this is Wine 11's session manager running on
    // BoxedWine's ST "normal" core (decode-x86-then-switch — no WASM JIT).
    // mIRC is not the work. wineboot + services + winedevice run first.
    // linux-wasm / QEMU TCG are a different class of emulator.
    // Mirror upstream boxedwine-shell.js getEmulatorParams (app zip → c:/files,
    // scratch d: drive, optional -w). Missing -mount_drive is fine for ski32
    // but keep parity so demos that touch D: behave the same.
    const params = ["-root", ROOT, "-zip", rootZip];
    if (appZip) {
      params.push("-mount", appZip, appDir);
    }
    params.push("-mount_drive", "/d_drive", "d");
    if (appZip) {
      params.push("-w", appDir);
    }
    params.push("-resolution", resolution);
    if (!sound) params.push("-nosound");
    // Default WINEDEBUG=-all. +loaddll/+tid on the ST interpreter is a
    // TRACE tax on every DLL in wineboot — it is not free. Opt in with
    // localStorage yore.wine.wineDebug (e.g. "+yore,+loaddll,+tid").
    // +relay is ST-pathological.
    const wineDebug = boot.wineDebug != null ? String(boot.wineDebug) : "-all";
    params.push("-env", "WINEDEBUG=" + wineDebug);
    // mscoree/mshtml: skip Gecko/Mono prompts. winemenubuilder: menu scrape.
    // Do NOT disable explorer.exe — Wine 11's wineboot waits on the shell and
    // never reaches the app (measured: 175s of "ran main loop", no yorewm).
    params.push("-env", "WINEDLLOVERRIDES=mscoree,mshtml,winemenubuilder.exe=");
    const wineCommand = ["/bin/wine"];
    if (program) {
      wineCommand.push(program);
      // Split on whitespace — PuTTY-style `-telnet 10.0.2.1`. No quoted
      // paths needed for Phase 1 demos.
      if (programArgs) {
        const extra = String(programArgs).trim().split(/\s+/).filter(Boolean);
        for (let i = 0; i < extra.length; i++) wineCommand.push(extra[i]);
      }
    } else {
      wineCommand.push("explorer", "/desktop=shell");
    }
    // Diagnostic-only full Wine traces can contain millions of lines. Keep
    // those writes entirely inside the BoxedWine worker/MEMFS and transfer the
    // finished buffer once on request; routing each line through printErr →
    // postMessage changes the workload being measured and can freeze the tab.
    const wineDebugFile = boot.wineDebugFile != null ? String(boot.wineDebugFile) : "";
    if (wineDebugFile) {
      const shellQuote = function (value) {
        return "'" + String(value).replace(/'/g, "'\\''") + "'";
      };
      // Warm the Wine prefix/session without relay first. Otherwise +relay
      // profiles Wine's one-time wineboot/services startup instead of the app
      // interval and can multiply launch time by more than 10×. The second
      // Wine invocation creates the target process with the requested debug
      // channels, preserving a full relay trace for that process.
      const command =
        "WINEDEBUG=-all '/bin/wine' wineboot -u >/dev/null 2>&1 && " +
        wineCommand.map(shellQuote).join(" ") +
        " 2>" +
        shellQuote(wineDebugFile);
      params.push("/bin/sh", "-c", command);
    } else {
      for (let i = 0; i < wineCommand.length; i++) params.push(wineCommand[i]);
    }
    log("Emulator params: " + params.join(" "));
    strace(
      "wine_args",
      "WINEDEBUG=" + wineDebug + (wineDebugFile ? " file=" + wineDebugFile : ""),
      params.join(" ").slice(0, 240),
    );
    return params;
  }

  async function setupFs() {
    status("Preparing filesystem…");
    try {
      FS.mkdir(ROOT);
    } catch (_) {}
    try {
      FS.mkdir("/d_drive");
    } catch (_) {}

    if (rootZipBytes) {
      status("Loading " + rootZip + "…");
      createFile(rootZip, rootZipBytes);
    } else {
      const rootBytes = await fetchBytes(rootZip);
      createFile(rootZip, rootBytes);
    }

    if (appZip) {
      if (appZipBytes) {
        status("Mounting " + appZip + "…");
        createFile(appZip, appZipBytes);
      } else {
        const appBytes = await fetchBytes(appZip);
        createFile(appZip, appBytes);
      }
    }
  }

  // Module must exist before boxedwine.js evaluates (it does
  // `var Module = typeof Module != 'undefined' ? Module : {}`).
  // Merge into any pre-seeded Module (bwNetSab / bwNetOnGo from the Worker).
  const prev = self.Module && typeof self.Module === "object" ? self.Module : {};
  self.Module = Object.assign(prev, {
    preRun: [
      function () {
        Module.addRunDependency("yore-boxedwine-setup");
        setupFs()
          .then(function () {
            const args = buildArgs();
            for (let i = 0; i < args.length; i++) Module.arguments.push(args[i]);
            status("Starting Wine…");
            strace("wine_start", "program=" + (program || "explorer"), "ok");
            Module.removeRunDependency("yore-boxedwine-setup");
          })
          .catch(function (err) {
            const msg = (err && err.message) || String(err);
            status("Boot failed: " + msg);
            strace("wine_start", "", "fail " + msg);
            console.error("[boxedwine] setup failed", err);
            try {
              self.postMessage({ type: "fatal", message: msg });
            } catch (_) {}
          });
      },
    ],
    arguments: [],
    canvas: boot.canvas,
    locateFile: function (path) {
      return base + path;
    },
    print: function (text) {
      // Worker onLog promotes real milestones; every Wine/emulator line also
      // enters the strace stream (in-Wine WINEDEBUG lands here).
      log(text);
      const t = String(text || "").trim();
      if (t) strace("wine", t.slice(0, 200), "ok");
    },
    printErr: function (text) {
      const t = String(text || "");
      console.error("[boxedwine " + stamp() + "]", t);
      if (t.trim()) strace("wine_err", t.trim().slice(0, 200), "err");
      // wineboot is intentionally absent in the TinyCore web FS (.so.hide);
      // ntdll fails fast (c0000135). Only appears if WINEDEBUG isn't -all.
      if (/failed to start wineboot|wineboot\.exe.*not found/i.test(t)) {
        status("Skipping wineboot (prebuilt prefix)…");
      }
    },
    setStatus: function (text) {
      if (text) status(text);
    },
    onAbort: function (what) {
      const msg = "aborted: " + what;
      status(msg);
      try {
        self.postMessage({ type: "fatal", message: msg });
      } catch (_) {}
    },
    onExit: function (code) {
      try {
        self.postMessage({ type: "exited", code: code | 0 });
      } catch (_) {}
    },
    onRuntimeInitialized: function () {
      // Relocatable/persistent JIT blocks cost runtime throughput. Yore does
      // not currently import a server JIT cache, so keep the faster normal
      // compiler unless a cache/recording path explicitly opts in.
      if (boot.jitPersistence !== true) return;
      try {
        if (typeof Module["_wasm_jit_set_persistence_active"] === "function") {
          Module["_wasm_jit_set_persistence_active"]();
          strace("jit_persist", "latch", "ok");
        }
      } catch (e) {
        strace("jit_persist", "", "fail " + ((e && e.message) || e));
      }
    },
  });
})();
