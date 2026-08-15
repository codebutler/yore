// yore-net.js — Emscripten JS library for BoxedWine → vnet.hostConnect.
// Linked via `--js-library=yore-net.js` (see build.sh). C++ (BOXEDWINE_YORE_VNET)
// calls bw_vnet_{socket,connect,send,recv,close,poll}; each is a synchronous
// SAB round using the same protocol as js/apps/wine/worker/winsock.ts.
//
// Before importScripts(boxedwine.js), the Worker must set:
//   Module.bwNetSab / Module.bwNetOnGo / Module.bwNetHeartbeat

addToLibrary({
  $BwVnet: {
    SOCK_OP: { SOCKET: 1, CONNECT: 2, SEND: 3, RECV: 4, CLOSE: 5, POLL: 6 },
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
    EINVAL: 22,
    ENOTCONN: 107,
    ECONNRESET: 104,
    ECONNREFUSED: 111,
    ENETUNREACH: 101,
    ENETDOWN: 100,
    EPROTOTYPE: 91,
    views: null,
    ready: null,
    readyLog: {},

    ensureViews() {
      if (this.views) return this.views;
      const sab = typeof Module !== "undefined" && Module["bwNetSab"];
      if (!sab) {
        err("[bw-vnet] Module.bwNetSab missing — sockets unavailable");
        return null;
      }
      this.views = {
        ctrl: new Int32Array(sab, 0, this.HEADER_SLOTS),
        data: new Uint8Array(sab, this.HEADER_SLOTS * 4),
        capacity: sab.byteLength - this.HEADER_SLOTS * 4,
      };
      return this.views;
    },

    ensureReady() {
      if (this.ready) return this.ready;
      const sab = typeof Module !== "undefined" && Module["bwNetReadySab"];
      if (!sab) return null;
      this.ready = new Int32Array(sab);
      return this.ready;
    },

    onGo() {
      try {
        if (typeof Module !== "undefined" && typeof Module["bwNetOnGo"] === "function") {
          Module["bwNetOnGo"]();
        }
      } catch (e) {
        err("[bw-vnet] onGo failed: " + e);
      }
    },

    heartbeat() {
      try {
        if (typeof Module !== "undefined" && typeof Module["bwNetHeartbeat"] === "function") {
          Module["bwNetHeartbeat"]();
        }
      } catch (_) {}
    },

    wsaToLinux(negWsa) {
      const wsa = -negWsa;
      switch (wsa) {
        case 10035:
          return -this.EAGAIN;
        case 10061:
          return -this.ECONNREFUSED;
        case 10054:
          return -this.ECONNRESET;
        case 10050:
          return -this.ENETDOWN;
        case 10057:
          return -this.ENOTCONN;
        case 10022:
          return -this.EINVAL;
        case 10041:
          return -this.EPROTOTYPE;
        default:
          return -this.EIO;
      }
    },

    round(op, fd, a, b, c, payload, deferred) {
      const v = this.ensureViews();
      if (!v) return -this.ENETUNREACH;
      const ctrl = v.ctrl;
      const data = v.data;
      ctrl[this.I_OP] = op;
      ctrl[this.I_FD] = fd | 0;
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
          console.log("[bw-vnet] round PENDING op=" + op + " " + pend + "ms");
        }
      }
      var took = Date.now() - t0;
      if (took > 1000) {
        console.log("[bw-vnet] round DONE op=" + op + " took " + took + "ms st=" + (ctrl[this.I_STATUS] | 0));
      }
      return ctrl[this.I_STATUS] | 0;
    },
  },

  bw_vnet_socket__deps: ["$BwVnet"],
  bw_vnet_socket(type, protocol) {
    // SOCK_STREAM=1, SOCK_DGRAM=2 (Phase 2 UDP via NetBackend.udpConnect).
    const t = type | 0;
    if (t !== 1 && t !== 2) return -BwVnet.EPROTOTYPE;
    if (Module["bwNetDebug"]) console.log("[bw-vnet] socket type="+type+" proto="+protocol);
    const st = BwVnet.round(BwVnet.SOCK_OP.SOCKET, 0, 2, t, protocol | 0, null, 0);
    if (st < 0) return BwVnet.wsaToLinux(st);
    return st;
  },

  bw_vnet_connect__deps: ["$BwVnet", "$UTF8ToString"],
  bw_vnet_connect(fd, hostPtr, port) {
    const host = UTF8ToString(hostPtr);
    if (Module["bwNetDebug"]) console.log("[bw-vnet] connect fd="+fd+" host="+host+" port="+port);
    if (!host) return -BwVnet.EINVAL;
    const enc = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
    let payload;
    if (enc) {
      payload = enc.encode(host);
    } else {
      payload = new Uint8Array(host.length);
      for (let i = 0; i < host.length; i++) payload[i] = host.charCodeAt(i) & 0xff;
    }
    const st = BwVnet.round(BwVnet.SOCK_OP.CONNECT, fd | 0, port & 0xffff, 0, 0, payload, 0);
    if (Module["bwNetDebug"]) console.log("[bw-vnet] connect status="+st);
    if (st < 0) return BwVnet.wsaToLinux(st);
    return 0;
  },

  bw_vnet_send__deps: ["$BwVnet"],
  bw_vnet_send(fd, ptr, len) {
    len = len | 0;
    if (len <= 0) return 0;
    if (Module["bwNetDebug"]) console.log("[bw-vnet] send fd="+fd+" len="+len);
    const v = BwVnet.ensureViews();
    if (!v) return -BwVnet.ENETUNREACH;
    const n = Math.min(len, v.capacity);
    const copy = new Uint8Array(n);
    copy.set(HEAPU8.subarray(ptr | 0, (ptr | 0) + n));
    const st = BwVnet.round(BwVnet.SOCK_OP.SEND, fd | 0, 0, 0, 0, copy, 0);
    if (st < 0) return BwVnet.wsaToLinux(st);
    return st;
  },

  bw_vnet_recv__deps: ["$BwVnet"],
  bw_vnet_recv(fd, ptr, len, nonblock) {
    len = len | 0;
    if (len <= 0) return 0;
    if (Module["bwNetDebug"]) console.log("[bw-vnet] recv fd="+fd+" len="+len+" nb="+nonblock);
    const v = BwVnet.ensureViews();
    if (!v) return -BwVnet.ENETUNREACH;
    const maxlen = Math.min(len, v.capacity);
    const st = BwVnet.round(BwVnet.SOCK_OP.RECV, fd | 0, maxlen, nonblock ? 1 : 0, 0, null, 1);
    if (st < 0) return BwVnet.wsaToLinux(st);
    const got = v.ctrl[BwVnet.I_LEN] | 0;
    if (got > 0) HEAPU8.set(v.data.subarray(0, got), ptr | 0);
    return got;
  },

  bw_vnet_close__deps: ["$BwVnet"],
  bw_vnet_close(fd) {
    BwVnet.round(BwVnet.SOCK_OP.CLOSE, fd | 0, 0, 0, 0, null, 0);
    return 0;
  },

  bw_vnet_poll__deps: ["$BwVnet"],
  bw_vnet_poll(fd) {
    const ready = BwVnet.ensureReady();
    if (ready && fd >= 0 && fd < ready.length) {
      const mask = Atomics.load(ready, fd);
      if (Module["bwNetDebug"] && BwVnet.readyLog[fd] !== mask) {
        BwVnet.readyLog[fd] = mask;
        console.log("[bw-vnet] poll-cache fd=" + fd + " ready=" + mask);
      }
      return mask;
    }
    return BwVnet.round(BwVnet.SOCK_OP.POLL, fd | 0, 0, 0, 0, null, 0);
  },
});
