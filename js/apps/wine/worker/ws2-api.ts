// ws2-api.ts — the host half of the Wine guest's ws2_32 surface beyond the
// core socket calls (issue #798).
//
// WHY THIS EXISTS. The vendored interpreter implements a handful of winsock
// entry points as real WAT handlers (socket/connect/send/recv/select/…, see
// src/api_table.json) and soft-stubs a few more from the FNV-hash chain in
// patches/z-winsock-async-select.patch. EVERYTHING ELSE traps: the runtime
// prints "UNIMPLEMENTED API: <name>" and executes `unreachable`, killing the
// guest. `inet_ntoa` was the first one a real winsock EXE hit (#798) — and it is
// not exotic, it is the line right after `gethostbyname` in every period example
// ever written. The audit behind this module walked the classic Winsock 1.1
// surface and filled in every entry point that could be given REAL behavior.
//
// The WAT side (patches/zz-winsock-surface.patch) does the minimum it must —
// read the stdcall args, convert pointer args to wasm offsets, clean the guest
// stack — and delegates the actual work to one host import, `sock_api(op, …)`,
// dispatched here. That keeps the hand-written WAT mechanical and puts the
// parsing/struct-marshalling in TypeScript, where it is bun-testable
// (ws2-api.test.ts) against a plain ArrayBuffer and a fake socket client.
//
// DELIBERATELY NOT IMPLEMENTED (they still trap, and now say so in a dialog —
// issue #797): the overlapped-I/O family (WSASend/WSARecv/WSAGetOverlappedResult),
// the Winsock 2 event objects (WSACreateEvent/WSAWaitForMultipleEvents/…), the
// WSAAsyncGetXByY resolvers, and service registration. Each needs machinery we
// don't have (real overlapped completion, waitable handles), and a stub that
// silently returns "success" would corrupt a guest's I/O far more confusingly
// than a named failure.
//
// DOM-free (webworker/es2022 libs only) so it compiles under the wine no-DOM
// gate and imports cleanly headless.

import {
  AF_INET,
  INADDR_NONE,
  SOCK_STREAM,
  SOCKET_ERROR,
  WSA,
  addrToDotted,
  dottedToAddr,
} from "./winsock.ts";

/** Op codes shared with the WAT side. Keep in sync with
 *  patches/zz-winsock-surface.patch — the numbers are the wire format. */
export const WS2_OP = {
  GETHOSTNAME: 1, // (bufWa, len)                        → 0 | -1
  GETSOCKOPT: 2, // (fd, level, optname, optvalWa, optlenWa) → 0 | -1
  SETLASTERROR: 3, // (err)                              → 0
  FD_ISSET: 4, // (fd, setWa)                            → 0 | 1
  GETSERVBYNAME: 5, // (nameWa, protoWa, bufWa, bufGuest) → guestPtr | 0
  GETSERVBYPORT: 6, // (netPort, protoWa, bufWa, bufGuest)→ guestPtr | 0
  GETPROTOBYNAME: 7, // (nameWa, bufWa, bufGuest)         → guestPtr | 0
  GETPROTOBYNUMBER: 8, // (num, bufWa, bufGuest)          → guestPtr | 0
  GETHOSTBYADDR: 9, // (addrWa, len, type, bufWa, bufGuest) → guestPtr | 0
  INET_NTOP: 10, // (af, srcWa, dstWa, size, dstGuest)    → guestPtr | 0
  INET_PTON: 11, // (af, srcWa, dstWa)                    → 1 | 0 | -1
  GETADDRINFO: 12, // (nodeWa, serviceWa, resWa, bufWa, bufGuest) → 0 | error
  SENDTO: 13, // (fd, bufWa, len, toWa)                   → count | -1
  RECVFROM: 14, // (fd, bufWa, len, fromWa, fromlenWa)    → count | -1
  BYTESWAP: 15, // (width /*2|4*/, value, outWa)          → 0
} as const;

/** Winsock error codes this module surfaces beyond winsock.ts's core set. */
export const WSA_EXTRA = {
  EFAULT: 10014,
  ENOPROTOOPT: 10042,
  EAFNOSUPPORT: 10047,
  ENOBUFS: 10055,
  HOST_NOT_FOUND: 11001,
  NO_DATA: 11004,
} as const;

const SOL_SOCKET = 0xffff;
const IPPROTO_TCP = 6;
const IPPROTO_UDP = 17;

/** getservbyname/getservbyport table — the services a period program actually
 *  asks for by name instead of hard-coding the port. Winsock reads
 *  %SystemRoot%\system32\drivers\etc\services; this IS our services file. */
const SERVICES: Array<{ name: string; port: number; proto: string }> = [
  { name: "echo", port: 7, proto: "tcp" },
  { name: "daytime", port: 13, proto: "tcp" },
  { name: "ftp-data", port: 20, proto: "tcp" },
  { name: "ftp", port: 21, proto: "tcp" },
  { name: "telnet", port: 23, proto: "tcp" },
  { name: "smtp", port: 25, proto: "tcp" },
  { name: "time", port: 37, proto: "tcp" },
  { name: "domain", port: 53, proto: "udp" },
  { name: "gopher", port: 70, proto: "tcp" },
  { name: "finger", port: 79, proto: "tcp" },
  { name: "http", port: 80, proto: "tcp" },
  { name: "www", port: 80, proto: "tcp" },
  { name: "www-http", port: 80, proto: "tcp" },
  { name: "pop3", port: 110, proto: "tcp" },
  { name: "nntp", port: 119, proto: "tcp" },
  { name: "ntp", port: 123, proto: "udp" },
  { name: "imap", port: 143, proto: "tcp" },
  { name: "irc", port: 194, proto: "tcp" },
  { name: "https", port: 443, proto: "tcp" },
  { name: "ircd", port: 6667, proto: "tcp" },
];

/** getprotobyname/getprotobynumber table (the etc\protocol file). */
const PROTOCOLS: Array<{ name: string; num: number }> = [
  { name: "ip", num: 0 },
  { name: "icmp", num: 1 },
  { name: "tcp", num: IPPROTO_TCP },
  { name: "udp", num: IPPROTO_UDP },
];

/** The slice of SyncSockClient this module needs (injected so tests can fake
 *  it — see winsock.ts for the real implementation). */
export interface Ws2Sock {
  assignAddr(host: string): number;
  hostForAddr(sAddr: number): string;
  setLastError(err: number): void;
  connect(fd: number, host: string, port: number): number;
  send(fd: number, bytes: Uint8Array): number;
  recv(fd: number, maxlen: number): { status: number; bytes: Uint8Array };
}

export interface Ws2Deps {
  /** The guest's wasm memory, re-read per call (memory.grow detaches views). */
  mem(): ArrayBufferLike;
  /** The live socket client, or null when the Internet uplink is off. */
  sock(): Ws2Sock | null;
  /** This machine's name, for gethostname (pc's net-fs hostname). */
  hostname(): string;
}

/** `sock_api(op, a0..a4)` — the single host import the WAT delegates to. */
export type Ws2Api = (
  op: number,
  a0: number,
  a1: number,
  a2: number,
  a3: number,
  a4: number,
) => number;

// ── struct writers (shared with guest-main's gethostbyname) ─────────────────

/**
 * Fill a winsock `hostent` for a single A record. `bufWa` is the buffer as a
 * wasm offset, `bufGuest` the SAME buffer as a guest address (internal pointers
 * must be guest addresses — that's what the program dereferences). Needs 256
 * bytes. Layout (offsets from the buffer start):
 *   0  h_name      → +32   12 h_addr_list → +20    28 aliases[0] = NULL
 *   4  h_aliases   → +28   16 in_addr (s_addr)     32 name bytes + NUL
 *   8  h_addrtype/h_length (2 shorts)
 *   20 addr_list[0] = &in_addr, 24 addr_list[1] = NULL
 */
export function writeHostent(
  buffer: ArrayBufferLike,
  bufWa: number,
  bufGuest: number,
  name: string,
  sAddr: number,
): void {
  const view = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const nameBytes = new TextEncoder().encode(name).subarray(0, 190);
  view.setUint32(bufWa + 0, bufGuest + 32, true); // h_name → name copy
  view.setUint32(bufWa + 4, bufGuest + 28, true); // h_aliases → [NULL]
  view.setUint16(bufWa + 8, AF_INET, true); // h_addrtype
  view.setUint16(bufWa + 10, 4, true); // h_length
  view.setUint32(bufWa + 12, bufGuest + 20, true); // h_addr_list → [&addr, NULL]
  view.setUint32(bufWa + 16, sAddr, true); // in_addr
  view.setUint32(bufWa + 20, bufGuest + 16, true); // h_addr_list[0]
  view.setUint32(bufWa + 24, 0, true); // h_addr_list[1] = NULL
  view.setUint32(bufWa + 28, 0, true); // h_aliases[0] = NULL
  u8.set(nameBytes, bufWa + 32);
  u8[bufWa + 32 + nameBytes.length] = 0;
}

// ── the dispatcher ──────────────────────────────────────────────────────────

export function createWs2Api(deps: Ws2Deps): Ws2Api {
  // sendto/recvfrom remember the peer a datagram socket was pointed at, so a
  // later recvfrom can fill in its `from` sockaddr (our streams are connected —
  // there is no other source to receive from).
  const peers = new Map<number, { sAddr: number; port: number }>();

  const u8 = (): Uint8Array => new Uint8Array(deps.mem());
  const dv = (): DataView => new DataView(deps.mem());

  /** NUL-terminated ASCII at a wasm offset (0 → ""). `.slice` (a copy), NOT
   *  `.subarray`: guest memory is a SharedArrayBuffer and TextDecoder rejects a
   *  shared-backed view ("must not be shared"). */
  const cstr = (wa: number): string => {
    if (!wa) return "";
    const mem = u8();
    let end = wa;
    while (end < mem.length && mem[end] !== 0) end++;
    return new TextDecoder().decode(mem.slice(wa, end));
  };

  const writeCstr = (wa: number, s: string): number => {
    const bytes = new TextEncoder().encode(s);
    const mem = u8();
    mem.set(bytes, wa);
    mem[wa + bytes.length] = 0;
    return bytes.length;
  };

  const fail = (err: number, ret = SOCKET_ERROR): number => {
    deps.sock()?.setLastError(err);
    return ret;
  };

  /**
   * 32-bit winsock `servent` = { char *s_name; char **s_aliases; short s_port;
   * char *s_proto; } — s_proto lands at +12 (the short at +8 is padded to 4).
   * Buffer layout: +16 name, +32 the NULL alias array, +48 proto.
   * `netPort` is already in network order (that's what s_port holds).
   */
  function writeServent(
    bufWa: number,
    bufGuest: number,
    name: string,
    netPort: number,
    proto: string,
  ): number {
    const view = dv();
    view.setUint32(bufWa + 0, bufGuest + 16, true); // s_name
    view.setUint32(bufWa + 4, bufGuest + 32, true); // s_aliases → [NULL]
    view.setUint16(bufWa + 8, netPort, true); // s_port
    view.setUint32(bufWa + 12, bufGuest + 48, true); // s_proto
    view.setUint32(bufWa + 32, 0, true); // aliases[0] = NULL
    writeCstr(bufWa + 16, name);
    writeCstr(bufWa + 48, proto);
    return bufGuest;
  }

  /** `protoent` = { char *p_name; char **p_aliases; short p_proto; } —
   *  p_proto is in HOST order (unlike s_port). +16 name, +32 alias array. */
  function writeProtoent(bufWa: number, bufGuest: number, name: string, num: number): number {
    const view = dv();
    view.setUint32(bufWa + 0, bufGuest + 16, true); // p_name
    view.setUint32(bufWa + 4, bufGuest + 32, true); // p_aliases → [NULL]
    view.setUint16(bufWa + 8, num, true); // p_proto
    view.setUint32(bufWa + 32, 0, true); // aliases[0] = NULL
    writeCstr(bufWa + 16, name);
    return bufGuest;
  }

  /** Resolve a name (or dotted literal) to the s_addr the guest should use.
   *  A NAME gets a synthetic address the socket client maps back on connect,
   *  exactly like gethostbyname — the Wisp relay does the real DNS. */
  function addrFor(host: string): number {
    const literal = dottedToAddr(host);
    if (literal !== INADDR_NONE) return literal;
    return deps.sock()?.assignAddr(host) ?? 0;
  }

  /** Read a sockaddr_in at a wasm offset → { host, port }. */
  function readSockaddr(wa: number): { host: string; port: number; sAddr: number } {
    const mem = u8();
    const port = (mem[wa + 2] << 8) | mem[wa + 3]; // sin_port, network order
    const sAddr =
      (mem[wa + 4] | (mem[wa + 5] << 8) | (mem[wa + 6] << 16) | (mem[wa + 7] << 24)) >>> 0;
    const sock = deps.sock();
    return { host: sock ? sock.hostForAddr(sAddr) : addrToDotted(sAddr), port, sAddr };
  }

  function writeSockaddr(wa: number, sAddr: number, port: number): void {
    const view = dv();
    view.setUint16(wa + 0, AF_INET, true); // sin_family
    view.setUint8(wa + 2, (port >> 8) & 0xff); // sin_port, network order
    view.setUint8(wa + 3, port & 0xff);
    view.setUint32(wa + 4, sAddr, true); // sin_addr
    view.setUint32(wa + 8, 0, true); // sin_zero[0..3]
    view.setUint32(wa + 12, 0, true); // sin_zero[4..7]
  }

  return function ws2Api(op, a0, a1, a2, a3, a4): number {
    switch (op) {
      case WS2_OP.GETHOSTNAME: {
        const name = deps.hostname() || "pc";
        if (!a0 || a1 <= name.length) return fail(WSA_EXTRA.EFAULT);
        writeCstr(a0, name);
        return 0;
      }

      case WS2_OP.GETSOCKOPT: {
        // Answer the options a program actually branches on; everything else
        // reads back 0 (a benign default) rather than trapping.
        const level = a1;
        const optname = a2;
        const optvalWa = a3;
        const optlenWa = a4;
        if (!optvalWa || !optlenWa) return fail(WSA_EXTRA.EFAULT);
        const view = dv();
        if (view.getInt32(optlenWa, true) < 4) return fail(WSA_EXTRA.EFAULT);
        let value = 0;
        if (level === SOL_SOCKET) {
          if (optname === 0x1008)
            value = SOCK_STREAM; // SO_TYPE
          else if (optname === 0x1001 || optname === 0x1002) value = 64 * 1024; // SND/RCVBUF
          // SO_ERROR (0x1007) and the flag options read back 0: a live Wisp
          // stream has no pending error, and nothing here is a listener.
        } else if (level === IPPROTO_TCP && optname === 1) {
          value = 1; // TCP_NODELAY — a Wisp stream never Nagles
        }
        view.setInt32(optvalWa, value, true);
        view.setInt32(optlenWa, 4, true);
        return 0;
      }

      case WS2_OP.SETLASTERROR:
        deps.sock()?.setLastError(a0 >>> 0);
        return 0;

      case WS2_OP.FD_ISSET: {
        // fd_set = { u_int fd_count; SOCKET fd_array[FD_SETSIZE]; }
        if (!a1) return 0;
        const view = dv();
        const count = Math.min(view.getUint32(a1, true), 1024);
        for (let i = 0; i < count; i++) {
          if (view.getUint32(a1 + 4 + i * 4, true) === a0 >>> 0) return 1;
        }
        return 0;
      }

      case WS2_OP.GETSERVBYNAME: {
        const name = cstr(a0).toLowerCase();
        const proto = cstr(a1).toLowerCase();
        const hit = SERVICES.find((s) => s.name === name && (!proto || s.proto === proto));
        if (!hit) return fail(WSA_EXTRA.NO_DATA, 0);
        return writeServent(a2, a3, hit.name, htons16(hit.port), hit.proto);
      }

      case WS2_OP.GETSERVBYPORT: {
        const port = ntohs16(a0 & 0xffff);
        const proto = cstr(a1).toLowerCase();
        const hit = SERVICES.find((s) => s.port === port && (!proto || s.proto === proto));
        if (!hit) return fail(WSA_EXTRA.NO_DATA, 0);
        return writeServent(a2, a3, hit.name, a0 & 0xffff, hit.proto);
      }

      case WS2_OP.GETPROTOBYNAME: {
        const hit = PROTOCOLS.find((p) => p.name === cstr(a0).toLowerCase());
        if (!hit) return fail(WSA_EXTRA.NO_DATA, 0);
        return writeProtoent(a1, a2, hit.name, hit.num);
      }

      case WS2_OP.GETPROTOBYNUMBER: {
        const hit = PROTOCOLS.find((p) => p.num === (a0 | 0));
        if (!hit) return fail(WSA_EXTRA.NO_DATA, 0);
        return writeProtoent(a1, a2, hit.name, hit.num);
      }

      case WS2_OP.GETHOSTBYADDR: {
        // No reverse DNS over Wisp: report the address's own dotted form as the
        // name (what a PTR-less lookup effectively yields) so callers that only
        // want to print h_name work, and h_addr_list is genuinely correct.
        if (a1 !== 4 || a2 !== AF_INET) return fail(WSA_EXTRA.EAFNOSUPPORT, 0);
        const view = dv();
        const sAddr = view.getUint32(a0, true);
        writeHostent(deps.mem(), a3, a4, addrToDotted(sAddr), sAddr);
        return a4;
      }

      case WS2_OP.INET_NTOP: {
        if (a0 !== AF_INET) return fail(WSA_EXTRA.EAFNOSUPPORT, 0);
        const text = addrToDotted(dv().getUint32(a1, true));
        if (a3 <= text.length) return fail(WSA_EXTRA.ENOBUFS, 0);
        writeCstr(a2, text);
        return a4;
      }

      case WS2_OP.INET_PTON: {
        if (a0 !== AF_INET) return fail(WSA_EXTRA.EAFNOSUPPORT);
        const parsed = dottedToAddr(cstr(a1));
        if (parsed === INADDR_NONE) return 0; // not a valid presentation form
        dv().setUint32(a2, parsed, true);
        return 1;
      }

      case WS2_OP.GETADDRINFO: {
        // One AF_INET/SOCK_STREAM result into the static buffer:
        //   +0  addrinfo (32 bytes)   +32 sockaddr_in (16)   +48 canonname
        const node = cstr(a0);
        const service = cstr(a1);
        if (!node && !service) return WSA_EXTRA.HOST_NOT_FOUND;
        const sAddr = node ? addrFor(node) : 0x0100007f; // no node → loopback
        if (!sAddr) return WSA_EXTRA.HOST_NOT_FOUND;
        let port = 0;
        if (service) {
          port = /^\d+$/.test(service)
            ? Number(service) & 0xffff
            : (SERVICES.find((s) => s.name === service.toLowerCase())?.port ?? 0);
        }
        const bufWa = a3;
        const bufGuest = a4;
        const view = dv();
        view.setInt32(bufWa + 0, 0, true); // ai_flags
        view.setInt32(bufWa + 4, AF_INET, true); // ai_family
        view.setInt32(bufWa + 8, SOCK_STREAM, true); // ai_socktype
        view.setInt32(bufWa + 12, IPPROTO_TCP, true); // ai_protocol
        view.setInt32(bufWa + 16, 16, true); // ai_addrlen
        view.setUint32(bufWa + 20, bufGuest + 48, true); // ai_canonname
        view.setUint32(bufWa + 24, bufGuest + 32, true); // ai_addr
        view.setUint32(bufWa + 28, 0, true); // ai_next
        writeSockaddr(bufWa + 32, sAddr, port);
        // ai_canonname lands at +48 in the static 256-byte addrinfo buffer
        // (winsock_addrinfo, 09a6-handlers-crt.wat) — cap like writeHostent's
        // name field so a long guest-supplied node string can't overrun it.
        {
          const canonBytes = new TextEncoder().encode(node || "localhost").subarray(0, 200);
          const mem = u8();
          mem.set(canonBytes, bufWa + 48);
          mem[bufWa + 48 + canonBytes.length] = 0;
        }
        view.setUint32(a2, bufGuest, true); // *res
        return 0;
      }

      case WS2_OP.SENDTO: {
        const sock = deps.sock();
        if (!sock) return fail(WSA.ENETDOWN);
        if (a3) {
          // First datagram to this peer: our transport is connection-oriented,
          // so point the stream at it once, then stream every later send.
          const to = readSockaddr(a3);
          const known = peers.get(a0);
          if (!known || known.sAddr !== to.sAddr || known.port !== to.port) {
            if (sock.connect(a0, to.host, to.port) !== 0) return SOCKET_ERROR;
            peers.set(a0, { sAddr: to.sAddr, port: to.port });
          }
        }
        return sock.send(a0, u8().slice(a1, a1 + a2));
      }

      case WS2_OP.RECVFROM: {
        const sock = deps.sock();
        if (!sock) return fail(WSA.ENETDOWN);
        const { status, bytes } = sock.recv(a0, a2);
        if (status < 0) return SOCKET_ERROR;
        if (bytes.length) u8().set(bytes, a1);
        if (a3) {
          const peer = peers.get(a0);
          writeSockaddr(a3, peer?.sAddr ?? 0, peer?.port ?? 0);
          if (a4) dv().setInt32(a4, 16, true); // *fromlen = sizeof(sockaddr_in)
        }
        return status;
      }

      case WS2_OP.BYTESWAP: {
        // WSAHtons/WSAHtonl/WSANtohs/WSANtohl — swap `a1` and store through a2.
        const view = dv();
        if (a0 === 2) view.setUint16(a2, ntohs16(a1 & 0xffff), true);
        else view.setUint32(a2, swap32(a1 >>> 0), true);
        return 0;
      }

      default:
        return fail(WSA.EINVAL);
    }
  };
}

/** host→network 16-bit swap (its own inverse, hence one helper for both). */
function htons16(v: number): number {
  return ((v & 0xff) << 8) | ((v >> 8) & 0xff);
}
const ntohs16 = htons16;

function swap32(v: number): number {
  return (
    (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) >>> 0
  );
}
