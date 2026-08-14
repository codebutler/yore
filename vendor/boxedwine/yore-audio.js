// yore-audio.js — Emscripten JS library for BoxedWine OSS → Yore PCM SAB bridge.
// Linked via `--js-library=yore-audio.js` (see build.sh). C++ (BOXEDWINE_YORE_AUDIO)
// calls bw_pcm_{open,write,close}; each is a synchronous SAB round.
//
// Before importScripts(boxedwine.js), the Worker must set:
//   Module.bwAudioSab / Module.bwAudioOnGo / Module.bwAudioHeartbeat

addToLibrary({
  $BwPcm: {
    PCM_OP: { OPEN: 1, WRITE: 2, CLOSE: 3 },
    I_TURN: 0,
    I_OP: 1,
    I_FD: 2,
    I_A: 3,
    I_B: 4,
    I_C: 5,
    I_STATUS: 6,
    I_LEN: 7,
    HEADER_SLOTS: 8,
    TURN_WORKER: 0,
    TURN_SERVICER: 1,
    WAIT_SLICE_MS: 250,
    ENODEV: 19,
    EIO: 5,
    views: null,

    ensureViews() {
      if (this.views) return this.views;
      const sab = typeof Module !== "undefined" && Module["bwAudioSab"];
      if (!sab) {
        err("[bw-pcm] Module.bwAudioSab missing — PCM bridge unavailable");
        return null;
      }
      this.views = {
        ctrl: new Int32Array(sab, 0, this.HEADER_SLOTS),
        data: new Uint8Array(sab, this.HEADER_SLOTS * 4),
        capacity: sab.byteLength - this.HEADER_SLOTS * 4,
      };
      return this.views;
    },

    onGo() {
      try {
        if (typeof Module !== "undefined" && typeof Module["bwAudioOnGo"] === "function") {
          Module["bwAudioOnGo"]();
        }
      } catch (e) {
        err("[bw-pcm] onGo failed: " + e);
      }
    },

    heartbeat() {
      try {
        if (typeof Module !== "undefined" && typeof Module["bwAudioHeartbeat"] === "function") {
          Module["bwAudioHeartbeat"]();
        }
      } catch (_) {}
    },

    round(op, a, b, c, payload, deferred) {
      const v = this.ensureViews();
      if (!v) return -this.ENODEV;
      const ctrl = v.ctrl;
      const data = v.data;
      ctrl[this.I_OP] = op;
      ctrl[this.I_FD] = 0;
      ctrl[this.I_A] = a | 0;
      ctrl[this.I_B] = b | 0;
      ctrl[this.I_C] = c | 0;
      if (payload && payload.length) {
        const n = Math.min(payload.length, v.capacity);
        data.set(payload.subarray(0, n), 0);
        ctrl[this.I_LEN] = n;
      } else {
        ctrl[this.I_LEN] = 0;
      }
      Atomics.store(ctrl, this.I_TURN, this.TURN_SERVICER);
      // Wake the main-thread servicer via the SAB itself (Atomics.waitAsync
      // peer) — the postMessage go below is UNRELIABLE from a blocked worker:
      // Chromium defers outbound worker messages until the worker yields or
      // GCs, measured at 25-38s mid-round (#859).
      Atomics.notify(ctrl, this.I_TURN);
      this.onGo();
      var t0 = Date.now();
      var warned = 0;
      while (Atomics.load(ctrl, this.I_TURN) === this.TURN_SERVICER) {
        Atomics.wait(ctrl, this.I_TURN, this.TURN_SERVICER, this.WAIT_SLICE_MS);
        if (Atomics.load(ctrl, this.I_TURN) !== this.TURN_SERVICER) break;
        if (deferred) this.heartbeat();
        var pend = Date.now() - t0;
        if (pend > warned + 5000) {
          warned = pend;
          console.log("[bw-pcm] round PENDING op=" + op + " " + pend + "ms");
        }
      }
      var took = Date.now() - t0;
      if (took > 1000) {
        console.log("[bw-pcm] round DONE op=" + op + " took " + took + "ms st=" + (ctrl[this.I_STATUS] | 0));
      }
      return ctrl[this.I_STATUS] | 0;
    },
  },

  bw_pcm_open__deps: ["$BwPcm"],
  bw_pcm_open(format, freq, channels) {
    if (Module["bwAudioDebug"]) {
      console.log("[bw-pcm] open fmt=" + format + " freq=" + freq + " ch=" + channels);
    }
    return BwPcm.round(BwPcm.PCM_OP.OPEN, format | 0, freq | 0, channels | 0, null, 0);
  },

  bw_pcm_write__deps: ["$BwPcm"],
  bw_pcm_write(ptr, len) {
    len = len | 0;
    if (len <= 0) return 0;
    const v = BwPcm.ensureViews();
    if (!v) return -BwPcm.ENODEV;
    const n = Math.min(len, v.capacity);
    const copy = new Uint8Array(n);
    copy.set(HEAPU8.subarray(ptr | 0, (ptr | 0) + n));
    return BwPcm.round(BwPcm.PCM_OP.WRITE, 0, 0, 0, copy, 0);
  },

  bw_pcm_close__deps: ["$BwPcm"],
  bw_pcm_close() {
    if (Module["bwAudioDebug"]) console.log("[bw-pcm] close");
    return BwPcm.round(BwPcm.PCM_OP.CLOSE, 0, 0, 0, null, 0);
  },
});
