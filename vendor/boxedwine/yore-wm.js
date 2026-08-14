// yore-wm.js — Emscripten JS library for BoxedWine → /dev/yorewm SAB bridge.
// Linked via `--js-library=yore-wm.js` (see build.sh). C++ (BOXEDWINE_YORE_WM)
// calls bw_yorewm_{write,read,poll}; each is a synchronous SAB round using the
// same turn protocol as yore-net.js / js/apps/wine/worker/winsock.ts.
//
// Before importScripts(boxedwine.js), the Worker must set:
//   Module.bwWmSab / Module.bwWmOnGo / Module.bwWmHeartbeat
//
// Ops (guest char-device messages, opaque to this library):
//   WRITE — guest→host payload bytes
//   READ  — host→guest into buffer (blocking or nonblock)
//   POLL  — readiness bitmask: bit0=readable, bit1=writable

addToLibrary({
  $BwYorewm: {
    WM_OP: { WRITE: 1, READ: 2, POLL: 3 },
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
    EAGAIN: 11,
    EIO: 5,
    ENODEV: 19,
    views: null,
    /** hwnds that sent CREATE (top-level product windows). Child POS/FLUSH
     *  must not wait on the host — that's a syscall per static control. */
    topHwnds: null,

    dropOrphanWrite(bytes) {
      // Complete the write in-process (Win95-shaped) when this isn't a
      // top-level we published. Avoids Atomics.wait for every child HWND.
      if (!bytes || bytes.length < 16) return false;
      if (bytes[0] !== 0x59 || bytes[1] !== 0x4f || bytes[2] !== 0x52 || bytes[3] !== 0x45)
        return false;
      var op = bytes[6] | (bytes[7] << 8);
      var hwnd =
        (bytes[12] | (bytes[13] << 8) | (bytes[14] << 16) | (bytes[15] << 24)) >>> 0;
      if (!this.topHwnds) this.topHwnds = Object.create(null);
      if (op === 1) {
        this.topHwnds[hwnd] = 1;
        return false;
      }
      // DESTROY / POS / TITLE / SURFACE_FLUSH for an unpublished hwnd.
      if (op === 2 || op === 3 || op === 4 || op === 5) {
        if (!this.topHwnds[hwnd]) {
          this.dropped = (this.dropped || 0) + 1;
          if (this.dropped === 1 || this.dropped % 500 === 0) {
            console.log("[bw-yorewm] dropOrphanWrite n=" + this.dropped + " lastOp=" + op);
          }
          return true;
        }
        if (op === 2) delete this.topHwnds[hwnd];
        return false;
      }
      return false;
    },

    /** POS/TITLE for a published top-level: don't Atomics.wait. */
    pushAsyncIfPosOrTitle(bytes) {
      if (!bytes || bytes.length < 16) return false;
      if (bytes[0] !== 0x59 || bytes[1] !== 0x4f || bytes[2] !== 0x52 || bytes[3] !== 0x45)
        return false;
      var op = bytes[6] | (bytes[7] << 8);
      if (op !== 3 && op !== 4) return false;
      var hwnd =
        (bytes[12] | (bytes[13] << 8) | (bytes[14] << 16) | (bytes[15] << 24)) >>> 0;
      if (!this.topHwnds || !this.topHwnds[hwnd]) return false;
      try {
        if (typeof Module !== "undefined" && typeof Module["bwWmPushWrite"] === "function") {
          Module["bwWmPushWrite"](bytes.slice());
          return true;
        }
      } catch (_) {}
      return false;
    },

    ensureViews() {
      if (this.views) return this.views;
      const sab = typeof Module !== "undefined" && Module["bwWmSab"];
      if (!sab) {
        err("[bw-yorewm] Module.bwWmSab missing — /dev/yorewm unavailable");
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
        if (typeof Module !== "undefined" && typeof Module["bwWmOnGo"] === "function") {
          Module["bwWmOnGo"]();
        }
      } catch (e) {
        err("[bw-yorewm] onGo failed: " + e);
      }
    },

    heartbeat() {
      try {
        if (typeof Module !== "undefined" && typeof Module["bwWmHeartbeat"] === "function") {
          Module["bwWmHeartbeat"]();
        }
      } catch (_) {}
    },

    opName(op) {
      if (op === this.WM_OP.WRITE) return "yorewm_write";
      if (op === this.WM_OP.READ) return "yorewm_read";
      if (op === this.WM_OP.POLL) return "yorewm_poll";
      return "yorewm_op" + op;
    },

    strace(op, args, result, dt) {
      try {
        if (typeof Module !== "undefined" && typeof Module["bwStrace"] === "function") {
          Module["bwStrace"](op, args, result, dt);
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
      var plen = 0;
      if (payload && payload.length) {
        const n = Math.min(payload.length, v.capacity);
        data.set(payload.subarray(0, n), 0);
        ctrl[this.I_LEN] = n;
        plen = n;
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
          console.log("[bw-yorewm] round PENDING op=" + op + " " + pend + "ms");
          this.strace(this.opName(op), "len=" + plen + " pending", "WAIT", pend);
        }
      }
      var took = Date.now() - t0;
      var st = ctrl[this.I_STATUS] | 0;
      if (took > 1000) {
        console.log("[bw-yorewm] round DONE op=" + op + " took " + took + "ms st=" + st);
      }
      var args = "len=" + plen;
      if (op === this.WM_OP.READ) args += " nb=" + (b | 0);
      this.strace(this.opName(op), args, String(st), took);
      return st;
    },
  },

  bw_yorewm_write__deps: ["$BwYorewm"],
  bw_yorewm_write(ptr, len) {
    len = len | 0;
    if (len <= 0) return 0;
    if (Module["bwWmDebug"]) console.log("[bw-yorewm] write len=" + len);
    const v = BwYorewm.ensureViews();
    if (!v) return -BwYorewm.ENODEV;
    const n = Math.min(len, v.capacity);
    const copy = new Uint8Array(n);
    copy.set(HEAPU8.subarray(ptr | 0, (ptr | 0) + n));
    if (BwYorewm.dropOrphanWrite(copy)) return n;
    if (BwYorewm.pushAsyncIfPosOrTitle(copy)) return n;
    const st = BwYorewm.round(BwYorewm.WM_OP.WRITE, 0, 0, 0, copy, 0);
    return st;
  },

  bw_yorewm_read__deps: ["$BwYorewm"],
  bw_yorewm_read(ptr, len, nonblock) {
    len = len | 0;
    if (len <= 0) return 0;
    if (Module["bwWmDebug"]) console.log("[bw-yorewm] read len=" + len + " nb=" + nonblock);
    const v = BwYorewm.ensureViews();
    if (!v) return -BwYorewm.ENODEV;
    const maxlen = Math.min(len, v.capacity);
    const st = BwYorewm.round(BwYorewm.WM_OP.READ, maxlen, nonblock ? 1 : 0, 0, null, 1);
    if (st < 0) return st;
    const got = v.ctrl[BwYorewm.I_LEN] | 0;
    if (got > 0) HEAPU8.set(v.data.subarray(0, got), ptr | 0);
    return got;
  },

  bw_yorewm_poll__deps: ["$BwYorewm"],
  bw_yorewm_poll() {
    return BwYorewm.round(BwYorewm.WM_OP.POLL, 0, 0, 0, null, 0);
  },
});
