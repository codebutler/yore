// vsock-mux.ts — transport-neutral host-side virtio-vsock STREAM protocol for
// the QEMU (wasm) backend (#644).
//
// The engine's virtio-vsock-wasm device (C — vendor/qemu/wasm-display.patch,
// hw/virtio/virtio-vsock-wasm.c) is a DUMB packet pipe: it runs the guest's
// three virtio-vsock virtqueues and shuttles RAW vsock packets (a 44-byte
// virtio_vsock_hdr + payload) between the guest and two lock-free rings in wasm
// memory — exactly the net/wasm.c shape, but carrying vsock packets instead of
// ethernet frames. ALL the protocol lives here, on the host, in JS: the
// REQUEST/RESPONSE handshake, credit-based flow control, RW payload, and
// SHUTDOWN/RST. Keeping the smarts in JS (a) makes them unit-testable under
// `bun test` and (b) mirrors the wasm Linux guest, whose host-side
// VsockVirtioDevice (vendor/linux-wasm/runtime/virtio/vsock-device.ts) runs the
// same protocol — this module is that logic re-expressed at raw-packet
// granularity instead of over a shared vring.
//
// The host-side socket surface it exposes (`listen`/`connect` + per-connection
// `onData`/`write`/`onClose`/`close`) is structurally identical to that device
// and to sdk/lib/emulator/internal/guest-ctl/protocol.ts's CtlConnection, so sdk/lib/emulator/internal/guest-ctl/vsock.ts's
// serveCtlVsock binds /Ctl to a VsockMux unchanged.
//
// Pure + dependency-injected: outbound packets go out through the `send`
// callback the embedder wires to the engine's rx ring; inbound packets arrive
// via deliver(). No DOM, no engine imports — loads headless.

// ---- virtio-vsock constants (uapi/linux/virtio_vsock.h) — mirrors the wasm
// Linux guest's vsock-device.js so the two protocol halves stay in lockstep. --
export const VSOCK_HDR_LEN = 44;

export const VMADDR_CID_HOST = 2; // the host (us)
export const VSOCK_GUEST_CID = 3; // the guest (served by the device's config space)

export const VIRTIO_VSOCK_TYPE_STREAM = 1;

export const VIRTIO_VSOCK_OP_INVALID = 0;
export const VIRTIO_VSOCK_OP_REQUEST = 1;
export const VIRTIO_VSOCK_OP_RESPONSE = 2;
export const VIRTIO_VSOCK_OP_RST = 3;
export const VIRTIO_VSOCK_OP_SHUTDOWN = 4;
export const VIRTIO_VSOCK_OP_RW = 5;
export const VIRTIO_VSOCK_OP_CREDIT_UPDATE = 6;
export const VIRTIO_VSOCK_OP_CREDIT_REQUEST = 7;

export const VIRTIO_VSOCK_SHUTDOWN_RCV = 1;
export const VIRTIO_VSOCK_SHUTDOWN_SEND = 2;

// The host rx window we advertise to the guest (buf_alloc). The guest may send
// up to this many un-consumed bytes before it must wait for our credit update.
// 256 KiB is comfortably above any /Ctl message; identical to vsock-device.js.
const HOST_BUF_ALLOC = 256 * 1024;

// Cap a single host→guest OP_RW packet's payload. A large write segments into
// several packets. The bound is the GUEST's rx buffer: mainline
// virtio_transport posts single 4 KiB rx buffers (VIRTIO_VSOCK_DEFAULT_RX_BUF_SIZE),
// and the device writes one packet (44-byte hdr + payload) per buffer — so a
// host→guest packet whose hdr+payload exceeds 4 KiB would be truncated into the
// guest buffer and corrupt the stream. 4032 leaves headroom under 4096 - 44.
// (/Ctl replies are far smaller; this only matters for a large CLIPSET/CLIPGET.)
const MAX_PKT_PAYLOAD = 4032;

interface VsockHdr {
  srcCid: bigint;
  dstCid: bigint;
  srcPort: number;
  dstPort: number;
  len: number;
  type: number;
  op: number;
  flags: number;
  bufAlloc: number;
  fwdCnt: number;
}

function decodeHdr(pkt: Uint8Array): VsockHdr {
  const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  return {
    srcCid: dv.getBigUint64(0, true),
    dstCid: dv.getBigUint64(8, true),
    srcPort: dv.getUint32(16, true),
    dstPort: dv.getUint32(20, true),
    len: dv.getUint32(24, true),
    type: dv.getUint16(28, true),
    op: dv.getUint16(30, true),
    flags: dv.getUint32(32, true),
    bufAlloc: dv.getUint32(36, true),
    fwdCnt: dv.getUint32(40, true),
  };
}

/**
 * One half of a vsock stream connection, as the host sees it — identified by
 * the (hostPort, guestPort) tuple. `write(bytes)` queues OP_RW packets to the
 * guest (respecting its advertised credit); `onData(cb)` delivers guest→host
 * payload; `close()` sends SHUTDOWN(both)+RST and tears the connection down.
 * This is the surface serveCtlVsock / handleCtlConnection consume.
 */
export class VsockConnection {
  hostPort: number;
  guestPort: number;
  open = true;
  // Credit accounting (host's view of the guest's rx window).
  peerBufAlloc = 0; // guest's advertised rx buffer size
  peerFwdCnt = 0; // bytes the guest reports consumed
  txCnt = 0; // total payload bytes we (host) have sent the guest
  // Host's own rx accounting (what we advertise back to the guest).
  rxFwdCnt = 0; // bytes we (host) have consumed from the guest
  private _mux: VsockMux;
  private _onData: ((bytes: Uint8Array) => void) | null = null;
  private _onClose: (() => void) | null = null;
  private _pendingTx: Uint8Array[] = []; // queued while over-credit

  constructor(mux: VsockMux, hostPort: number, guestPort: number) {
    this._mux = mux;
    this.hostPort = hostPort >>> 0;
    this.guestPort = guestPort >>> 0;
  }

  /** Subscribe to guest→host payload bytes. */
  onData(cb: (bytes: Uint8Array) => void): this {
    this._onData = cb;
    return this;
  }

  /** Subscribe to connection teardown (guest RST/SHUTDOWN or host close). */
  onClose(cb: () => void): this {
    this._onClose = cb;
    return this;
  }

  /** Bytes the guest will currently accept (advertised window minus inflight). */
  creditAvailable(): number {
    const inflight = (this.txCnt - this.peerFwdCnt) >>> 0;
    return Math.max(0, this.peerBufAlloc - inflight);
  }

  /** Queue payload bytes to the guest as OP_RW packets, honoring guest credit. */
  write(bytes: Uint8Array | ArrayLike<number>): boolean {
    if (!this.open) return false;
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (buf.length) this._pendingTx.push(buf);
    this._mux._flushConnection(this);
    return true;
  }

  /** Full close: SHUTDOWN(both) then RST. */
  close(): void {
    if (!this.open) return;
    this._mux._closeConnection(this, true);
  }

  // ---- internals the mux drives ----
  _deliver(payload: Uint8Array): void {
    this.rxFwdCnt = (this.rxFwdCnt + payload.length) >>> 0;
    this._onData?.(payload);
  }
  _fireClose(): void {
    this._onClose?.();
  }
  _pending(): Uint8Array[] {
    return this._pendingTx;
  }
  _clearPending(): void {
    this._pendingTx = [];
  }
}

export interface VsockMuxOpts {
  /** Emit one raw vsock packet (hdr + payload) toward the guest (rx ring). */
  send: (packet: Uint8Array) => void;
  /** CID served in the device's config space (default VSOCK_GUEST_CID = 3). */
  guestCid?: number;
  /** Optional log sink for protocol warnings (default: swallow). */
  log?: (msg: string) => void;
}

/**
 * Host-side virtio-vsock STREAM protocol mux. Feed it guest→host packets with
 * deliver(); it runs the protocol and emits host→guest packets through `send`.
 * The socket API (listen/connect) is what pc's /Ctl consumer binds to.
 */
export class VsockMux {
  private _send: (packet: Uint8Array) => void;
  private _log: (msg: string) => void;
  guestCid: bigint;
  // port -> onConnection callback
  private _listeners = new Map<number, (conn: VsockConnection) => void>();
  // `${hostPort}:${guestPort}` -> connection
  private _conns = new Map<string, VsockConnection>();
  private _nextHostPort = 1024;

  constructor(opts: VsockMuxOpts) {
    this._send = opts.send;
    this._log = opts.log ?? (() => {});
    this.guestCid = BigInt((opts.guestCid ?? VSOCK_GUEST_CID) >>> 0);
  }

  // ---- host-side socket API (the surface pc's /Ctl consumer plugs into) ----

  /**
   * Listen for guest-initiated stream connections to `port`. `onConnection`
   * fires with a VsockConnection once the guest completes the REQUEST→RESPONSE
   * handshake — the same shape serveCtlVsock expects.
   */
  listen(port: number, onConnection: (conn: VsockConnection) => void): void {
    this._listeners.set(port >>> 0, onConnection);
  }

  /** Stop listening on a port. */
  unlisten(port: number): void {
    this._listeners.delete(port >>> 0);
  }

  /**
   * Host-initiated connect to a guest-side listening `port`. Returns a
   * VsockConnection immediately; it becomes usable once the guest replies
   * RESPONSE. Mostly for tests + symmetry — /Ctl is guest-initiated.
   */
  connect(guestPort: number): VsockConnection {
    const hostPort = this._nextHostPort++;
    const conn = new VsockConnection(this, hostPort, guestPort >>> 0);
    conn.open = false; // not usable until the guest RESPONSEs
    conn.peerBufAlloc = HOST_BUF_ALLOC; // optimistic; corrected by the reply
    this._conns.set(this._key(conn), conn);
    this._sendCtl(conn, VIRTIO_VSOCK_OP_REQUEST);
    return conn;
  }

  private _key(conn: VsockConnection): string {
    return `${String(conn.hostPort)}:${String(conn.guestPort)}`;
  }

  // ---- inbound (guest → host) ----

  /**
   * Handle one raw guest→host packet (from the engine's tx ring). Parses the
   * header, runs the protocol, and may emit host→guest packets via `send`.
   */
  deliver(packet: Uint8Array): void {
    if (packet.length < VSOCK_HDR_LEN) {
      this._log(`[vsock] short packet (${String(packet.length)} < ${String(VSOCK_HDR_LEN)})`);
      return;
    }
    const hdr = decodeHdr(packet);
    // guest→host: src=guest, dst=host. Our key is (hostPort, guestPort).
    const hostPort = hdr.dstPort;
    const guestPort = hdr.srcPort;
    const key = `${String(hostPort)}:${String(guestPort)}`;
    let conn = this._conns.get(key);

    switch (hdr.op) {
      case VIRTIO_VSOCK_OP_REQUEST: {
        const onConn = this._listeners.get(hostPort);
        if (!onConn) {
          this._sendRst(hostPort, guestPort);
          return;
        }
        conn = new VsockConnection(this, hostPort, guestPort);
        conn.peerBufAlloc = hdr.bufAlloc;
        conn.peerFwdCnt = hdr.fwdCnt;
        this._conns.set(key, conn);
        this._sendCtl(conn, VIRTIO_VSOCK_OP_RESPONSE);
        try {
          onConn(conn);
        } catch (e) {
          // Preserve the existing native diagnostic interpolation and its coercion failures.
          // oxlint-disable-next-line typescript/restrict-template-expressions
          this._log(`[vsock] listener threw: ${e}`);
        }
        return;
      }
      case VIRTIO_VSOCK_OP_RESPONSE: {
        if (!conn) return;
        conn.peerBufAlloc = hdr.bufAlloc;
        conn.peerFwdCnt = hdr.fwdCnt;
        conn.open = true;
        this._flushConnection(conn);
        return;
      }
      case VIRTIO_VSOCK_OP_RW: {
        if (!conn) {
          this._sendRst(hostPort, guestPort);
          return;
        }
        conn.peerBufAlloc = hdr.bufAlloc;
        conn.peerFwdCnt = hdr.fwdCnt;
        const payload = packet.subarray(VSOCK_HDR_LEN, VSOCK_HDR_LEN + hdr.len);
        conn._deliver(Uint8Array.from(payload)); // copy out of the ring buffer
        this._sendCtl(conn, VIRTIO_VSOCK_OP_CREDIT_UPDATE); // ack consumption
        this._flushConnection(conn); // guest window may have grown
        return;
      }
      case VIRTIO_VSOCK_OP_CREDIT_UPDATE: {
        if (!conn) return;
        conn.peerBufAlloc = hdr.bufAlloc;
        conn.peerFwdCnt = hdr.fwdCnt;
        this._flushConnection(conn);
        return;
      }
      case VIRTIO_VSOCK_OP_CREDIT_REQUEST: {
        if (conn) this._sendCtl(conn, VIRTIO_VSOCK_OP_CREDIT_UPDATE);
        return;
      }
      case VIRTIO_VSOCK_OP_SHUTDOWN: {
        if (!conn) return;
        const both = VIRTIO_VSOCK_SHUTDOWN_RCV | VIRTIO_VSOCK_SHUTDOWN_SEND;
        if ((hdr.flags & both) === both) this._closeConnection(conn, true);
        return;
      }
      case VIRTIO_VSOCK_OP_RST: {
        if (conn) this._closeConnection(conn, false);
        return;
      }
      default:
        this._log(`[vsock] unhandled op ${String(hdr.op)}`);
    }
  }

  // ---- outbound (host → guest) ----

  /** Build a virtio_vsock_hdr (+ optional payload) and emit it via `send`. */
  private _emit(
    srcPort: number,
    dstPort: number,
    op: number,
    payload: Uint8Array | null,
    flags: number,
    conn: VsockConnection | null,
  ): void {
    const plen = payload ? payload.length : 0;
    const pkt = new Uint8Array(VSOCK_HDR_LEN + plen);
    const dv = new DataView(pkt.buffer);
    dv.setBigUint64(0, BigInt(VMADDR_CID_HOST), true); // src_cid = host
    dv.setBigUint64(8, this.guestCid, true); // dst_cid = guest
    dv.setUint32(16, srcPort >>> 0, true);
    dv.setUint32(20, dstPort >>> 0, true);
    dv.setUint32(24, plen, true);
    dv.setUint16(28, VIRTIO_VSOCK_TYPE_STREAM, true);
    dv.setUint16(30, op, true);
    dv.setUint32(32, (flags || 0) >>> 0, true);
    dv.setUint32(36, HOST_BUF_ALLOC, true); // buf_alloc (host rx window)
    dv.setUint32(40, conn ? conn.rxFwdCnt >>> 0 : 0, true); // fwd_cnt
    if (payload) pkt.set(payload, VSOCK_HDR_LEN);
    this._send(pkt);
  }

  private _sendCtl(conn: VsockConnection, op: number, flags = 0): void {
    this._emit(conn.hostPort, conn.guestPort, op, null, flags, conn);
  }

  private _sendRst(hostPort: number, guestPort: number): void {
    this._emit(hostPort, guestPort, VIRTIO_VSOCK_OP_RST, null, 0, null);
  }

  /**
   * Flush a connection's pending tx bytes to the guest as OP_RW packets,
   * bounded by the guest's advertised credit. Bytes that don't fit stay queued
   * for the next credit update. (Unlike the vring device there is no rx-buffer
   * backpressure here — `send` always accepts the packet.)
   */
  _flushConnection(conn: VsockConnection): void {
    if (!conn.open) return;
    const pending = conn._pending();
    while (pending.length) {
      const credit = conn.creditAvailable();
      if (credit <= 0) break; // guest window full — wait for a credit update
      const head = pending[0];
      if (!head) throw new Error("Vsock pending queue is inconsistent");
      const n = Math.min(head.length, credit, MAX_PKT_PAYLOAD);
      this._emit(conn.hostPort, conn.guestPort, VIRTIO_VSOCK_OP_RW, head.subarray(0, n), 0, conn);
      conn.txCnt = (conn.txCnt + n) >>> 0;
      if (n >= head.length) pending.shift();
      else pending[0] = head.subarray(n);
    }
  }

  /**
   * Tear a connection down. If `sendShutdown`, emit SHUTDOWN(both)+RST first
   * (host-initiated/full close); otherwise it's an ack of a guest RST. Fires
   * onClose and forgets the connection.
   */
  _closeConnection(conn: VsockConnection, sendShutdown: boolean): void {
    if (!conn.open && !this._conns.has(this._key(conn))) return;
    if (sendShutdown) {
      this._sendCtl(
        conn,
        VIRTIO_VSOCK_OP_SHUTDOWN,
        VIRTIO_VSOCK_SHUTDOWN_RCV | VIRTIO_VSOCK_SHUTDOWN_SEND,
      );
      this._sendCtl(conn, VIRTIO_VSOCK_OP_RST);
    }
    conn.open = false;
    conn._clearPending();
    this._conns.delete(this._key(conn));
    try {
      conn._fireClose();
    } catch (e) {
      // Preserve the existing native diagnostic interpolation and its coercion failures.
      // oxlint-disable-next-line typescript/restrict-template-expressions
      this._log(`[vsock] onClose threw: ${e}`);
    }
  }

  /** Drop all state and notify open connections after every write is refused.
   * Does not emit RSTs — the guest is going away. */
  destroy(): void {
    this._listeners.clear();
    const closing: VsockConnection[] = [];
    for (const conn of this._conns.values()) {
      if (conn.open) closing.push(conn);
      conn.open = false;
      conn._clearPending();
    }
    this._conns.clear();
    // Refuse every old write before callbacks run. A callback may destroy the
    // mux again; the old connections have already left its ownership map.
    const failures: unknown[] = [];
    for (const conn of closing) {
      try {
        conn._fireClose();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Vsock close callbacks failed");
  }
}
