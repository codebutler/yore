// guest-tcp6.mjs — an in-page fake guest NIC for the keyed-prefix e2e scripts
// (plan L10: keyed-prefix-slaac.mjs + keyed-lan-cross-pc.mjs).
//
// Loaded INSIDE the app page (served same-origin by dev-server.py; the .ts
// import below rides the service-worker transpiler), and attached to the LIVE
// vnet via vnet.addPort(guest.stream). It speaks just enough IPv6/NDP/TCP to
// act as a SLAAC-era guest: it collects Router Advertisements (with Prefix
// Info lifetimes), answers Neighbor Solicitations for its own address, and
// runs a loss-free mini TCP endpoint (client connect + echo listener) so a
// script can drive a real HTTP request — or serve one — through the real
// lwIP bridge/TUN/slirp path with no emulator boot.
//
// Deliberately minimal: no retransmit/reassembly (the in-process path is
// lossless and in-order), one MSS option, fixed ISSes.

import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  formatIp,
  parseIpv6Text,
  ETHERTYPE_IPV6,
  IPV6_NEXT_ICMPV6,
  IPV6_NEXT_TCP,
  IPV6_NEXT_UDP,
  ICMPV6_ECHO_REQUEST,
  ICMPV6_ECHO_REPLY,
  ICMPV6_ROUTER_SOLICIT,
  ICMPV6_ROUTER_ADVERT,
  ICMPV6_NEIGHBOR_SOLICIT,
  ICMPV6_NEIGHBOR_ADVERT,
} from "../../../sdk/system/vnet/internal/wan/codecs.ts";

/** @typedef {ReturnType<typeof parseEthernet>} Packet */
/** @typedef {{role: string, localPort: number, remoteB: Uint8Array, remotePort: number, seq: number, ackn: number, est: boolean, recv: Uint8Array[], echo?: boolean, events: {syn?: boolean,ack?: boolean,fin?: boolean,rst?: boolean,len:number}[], opened?: Promise<void>, closed?: Promise<string>, _close?: (reason:string) => void, _openResolve?: () => void, _openReject?: (error:Error) => void, rstSeen?: boolean, finSeen?: boolean}} TcpState */
/** @typedef {{seq?:number,ackn?:number,syn?:boolean,ack?:boolean,psh?:boolean,fin?:boolean,rst?:boolean,mss?:number}} TcpFlags */

const GW_MAC = "52:54:00:cb:00:01"; // the lwIP bridge/gateway MAC (sdk/system/vnet.ts)

/** @param {string} m */
const hexMac = (m) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));

/** @param {Uint8Array[]} arrs */
function concat(arrs) {
  let n = 0;
  for (const a of arrs) n += a.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

/**
 * Parse every Prefix Information option (type 3) out of a parsed RA packet.
 * Returns [{ prefix, prefixLen, valid, preferred }] — prefix as compressed
 * text of the option's 16 prefix bytes.
 */
/** @param {Packet} p */
export function raPrefixInfos(p) {
  if (!p.icmp || p.icmp.type !== ICMPV6_ROUTER_ADVERT) return [];
  const body = p.icmp.data;
  const out = [];
  let o = 12; // cur-hop(1) flags(1) lifetime(2) reachable(4) retrans(4)
  while (o + 2 <= body.length) {
    const type = body[o];
    const len = body[o + 1] * 8;
    if (len < 8 || o + len > body.length) break;
    if (type === 3 && len >= 32) {
      const dv = new DataView(body.buffer, body.byteOffset + o, len);
      out.push({
        prefix: formatIp(body.subarray(o + 16, o + 32)),
        prefixLen: body[o + 2],
        valid: dv.getUint32(4),
        preferred: dv.getUint32(8),
      });
    }
    o += len;
  }
  return out;
}

/**
 * Create a fake guest NIC. `addr` is the guest's global IPv6 (text); `mac`
 * its MAC. Returns { stream, ras, packets, solicitRouters, solicitGateway,
 * connect, listen } — pass `stream` to vnet.addPort(stream, { mac }).
 */
/** @param {{mac:string,addr:string}} options */
export function makeGuest({ mac, addr }) {
  const enc = createEthEncoderBuf();
  const macB = hexMac(mac);
  const gwMacB = hexMac(GW_MAC);
  const addrB = parseIpv6Text(addr);
  const addrText = formatIp(addrB);

  /** @type {((frame: Uint8Array) => void) | null} */
  let push = null;
  const readable = new ReadableStream({
    /** @param {ReadableStreamDefaultController<Uint8Array>} c */
    start(c) {
      push = (f) => {
        c.enqueue(f);
      };
    },
  });
  /** @type {Packet[]} */
  const packets = [];
  /** @type {{prefixes: ReturnType<typeof raPrefixInfos>, routerLifetime: number}[]} */
  const ras = [];
  /** @type {Map<string, TcpState>} */
  const conns = new Map(); // `${local}|${remoteIp}|${remotePort}` → state
  /** @type {Map<number, {echo:boolean}>} */
  const listeners = new Map(); // port → { echo }
  /** @type {Set<number>} */
  const udpListeners = new Set();
  /** @type {Map<number, (data:Uint8Array) => void>} */
  const udpPending = new Map();
  /** @type {Map<string, (ok:boolean) => void>} */
  const icmpPending = new Map();

  /** @param {Parameters<typeof makePacket>[1]} spec */
  const send = (spec) => {
    if (!push) throw new Error("Guest NIC readable stream did not initialize");
    push(makePacket(enc, spec));
  };

  /** @param {Uint8Array} dest6
   * @param {number} type
   * @param {Uint8Array} data */
  function icmpTo(dest6, type, data, hopLimit = 255) {
    send({
      eth: { ethertype: ETHERTYPE_IPV6, src: macB, dest: gwMacB },
      ipv6: { nextHeader: IPV6_NEXT_ICMPV6, src: addrB, dest: dest6, hopLimit },
      icmp: { type, code: 0, data },
    });
  }

  /** @param {TcpState} st
   * @param {TcpFlags} flags
   * @param {Uint8Array} [data] */
  function sendTcp(st, flags, data) {
    send({
      eth: { ethertype: ETHERTYPE_IPV6, src: macB, dest: gwMacB },
      ipv6: { nextHeader: IPV6_NEXT_TCP, src: addrB, dest: st.remoteB, hopLimit: 64 },
      tcp: {
        sport: st.localPort,
        dport: st.remotePort,
        seq: flags.seq ?? st.seq,
        ackn: flags.ackn ?? st.ackn,
        winsize: 64240,
        syn: !!flags.syn,
        ack: !!flags.ack,
        psh: !!flags.psh,
        fin: !!flags.fin,
        rst: !!flags.rst,
        options: flags.mss ? { mss: flags.mss } : undefined,
      },
      tcp_data: data,
    });
  }

  /** @param {Uint8Array} dest
   * @param {number} sport
   * @param {number} dport
   * @param {Uint8Array} data */
  function sendUdp(dest, sport, dport, data) {
    send({
      eth: { ethertype: ETHERTYPE_IPV6, src: macB, dest: gwMacB },
      ipv6: { nextHeader: IPV6_NEXT_UDP, src: addrB, dest, hopLimit: 64 },
      udp: { sport, dport, data },
    });
  }

  /** @param {TcpState} st */
  function makeHandle(st) {
    return {
      opened: st.opened,
      closed: st.closed,
      /** @param {Uint8Array} bytes */
      send(bytes) {
        sendTcp(st, { psh: true, ack: true }, bytes);
        st.seq = (st.seq + bytes.length) >>> 0;
      },
      bytes() {
        return concat(st.recv);
      },
      text() {
        return new TextDecoder().decode(concat(st.recv));
      },
      state: st,
    };
  }

  /** @param {Packet} p */
  function handleTcp(p) {
    if (!p.tcp || !p.ipv6) return;
    const t = p.tcp;
    const srcText = formatIp(p.ipv6.src);
    const key = `${String(t.dport)}|${srcText}|${String(t.sport)}`;
    let st = conns.get(key);
    if (!st && t.syn && !t.ack && listeners.has(t.dport)) {
      // Passive open on a listener.
      st = {
        role: "server",
        localPort: t.dport,
        remoteB: p.ipv6.src.slice(),
        remotePort: t.sport,
        seq: 5001,
        ackn: (t.seq + 1) >>> 0,
        est: false,
        recv: [],
        echo: listeners.get(t.dport).echo,
        events: [],
      };
      st.closed = new Promise((r) => (st._close = r));
      conns.set(key, st);
      sendTcp(st, { seq: 5000, syn: true, ack: true, mss: 1460 });
      return;
    }
    if (!st) return;
    st.events.push({
      syn: t.syn,
      ack: t.ack,
      fin: t.fin,
      rst: t.rst,
      len: p.tcp_data ? p.tcp_data.length : 0,
    });
    if (t.rst) {
      st.rstSeen = true;
      st._openReject?.(new Error("rst"));
      st._close?.("rst");
      return;
    }
    if (st.role === "client" && t.syn && t.ack && !st.est) {
      st.est = true;
      st.ackn = (t.seq + 1) >>> 0;
      sendTcp(st, { ack: true });
      st._openResolve?.();
      return;
    }
    if (st.role === "server" && t.ack && !st.est) st.est = true;
    const len = p.tcp_data ? p.tcp_data.length : 0;
    if (len) {
      if (t.seq === st.ackn) {
        st.ackn = (st.ackn + len) >>> 0;
        st.recv.push(p.tcp_data.slice());
        sendTcp(st, { ack: true });
        if (st.echo) {
          sendTcp(st, { psh: true, ack: true }, p.tcp_data.slice());
          st.seq = (st.seq + len) >>> 0;
        }
      } else {
        sendTcp(st, { ack: true }); // out-of-order/dup: re-ACK, don't consume
      }
    }
    if (t.fin) {
      st.ackn = (st.ackn + 1) >>> 0;
      sendTcp(st, { ack: true });
      st.finSeen = true;
      st._close?.("fin");
    }
  }

  /** @param {Uint8Array} frame */
  function handleFrame(frame) {
    let p;
    try {
      p = parseEthernet(frame);
    } catch {
      return;
    }
    packets.push(p);
    if (!p.ipv6) return;
    if (p.icmp) {
      if (p.icmp.type === ICMPV6_ROUTER_ADVERT) {
        ras.push({
          prefixes: raPrefixInfos(p),
          routerLifetime: (p.icmp.data[2] << 8) | p.icmp.data[3],
        });
      } else if (p.icmp.type === ICMPV6_NEIGHBOR_SOLICIT) {
        // Answer NS for OUR address with a solicited+override NA (+ TLLAO).
        const target = p.icmp.data.subarray(4, 20);
        if (formatIp(target) === addrText) {
          const body = new Uint8Array(28); // flags(4) target(16) TLLAO(8)
          body[0] = 0x60; // S+O
          body.set(target, 4);
          body[20] = 2; // Target Link-Layer Address
          body[21] = 1;
          body.set(macB, 22);
          icmpTo(p.ipv6.src, ICMPV6_NEIGHBOR_ADVERT, body);
        }
      } else if (p.icmp.type === ICMPV6_ECHO_REQUEST && formatIp(p.ipv6.dest) === addrText) {
        icmpTo(p.ipv6.src, ICMPV6_ECHO_REPLY, p.icmp.data, 64);
      } else if (p.icmp.type === ICMPV6_ECHO_REPLY && formatIp(p.ipv6.dest) === addrText) {
        const key = `${String((p.icmp.data[0] << 8) | p.icmp.data[1])}:${String(
          (p.icmp.data[2] << 8) | p.icmp.data[3],
        )}`;
        const pending = icmpPending.get(key);
        if (pending) {
          icmpPending.delete(key);
          pending(true);
        }
      }
      return;
    }
    if (p.udp && formatIp(p.ipv6.dest) === addrText) {
      if (udpListeners.has(p.udp.dport)) {
        sendUdp(p.ipv6.src, p.udp.dport, p.udp.sport, p.udp.data.slice());
      } else {
        const pending = udpPending.get(p.udp.dport);
        if (pending) {
          udpPending.delete(p.udp.dport);
          pending(p.udp.data.slice());
        }
      }
      return;
    }
    if (p.tcp && formatIp(p.ipv6.dest) === addrText) handleTcp(p);
  }

  const writable = new WritableStream({
    /** @param {Uint8Array} f */
    write(f) {
      handleFrame(f);
    },
  });

  return {
    stream: { readable, writable },
    mac,
    addr: addrText,
    packets,
    ras,
    /** Router Solicitation (with SLLAO) to ff02::2. */
    solicitRouters() {
      const body = new Uint8Array(12); // reserved(4) + SLLAO(8)
      body[4] = 1;
      body[5] = 1;
      body.set(macB, 6);
      send({
        eth: {
          ethertype: ETHERTYPE_IPV6,
          src: macB,
          dest: Uint8Array.of(0x33, 0x33, 0, 0, 0, 2),
        },
        ipv6: {
          nextHeader: IPV6_NEXT_ICMPV6,
          src: addrB,
          dest: parseIpv6Text("ff02::2"),
          hopLimit: 255,
        },
        icmp: { type: ICMPV6_ROUTER_SOLICIT, code: 0, data: body },
      });
    },
    /** NS (with SLLAO) for the gateway address so lwIP learns our MAC. */
    /** @param {string} gw6 */
    solicitGateway(gw6) {
      const body = new Uint8Array(28); // reserved(4) target(16) SLLAO(8)
      body.set(parseIpv6Text(gw6), 4);
      body[20] = 1; // Source Link-Layer Address
      body[21] = 1;
      body.set(macB, 22);
      icmpTo(parseIpv6Text(gw6), ICMPV6_NEIGHBOR_SOLICIT, body);
    },
    /** Active TCP open to [dst]:dport. Returns a handle; await handle.opened. */
    /** @param {{dst:string,dport:number,sport?:number}} options */
    connect({ dst, dport, sport }) {
      const local = sport || 49000 + Math.floor(Math.random() * 5000);
      const remoteB = parseIpv6Text(dst);
      /** @type {TcpState} */
      const st = {
        role: "client",
        localPort: local,
        remoteB,
        remotePort: dport,
        seq: 1001,
        ackn: 0,
        est: false,
        recv: [],
        events: [],
      };
      st.opened = new Promise((res, rej) => {
        st._openResolve = res;
        st._openReject = rej;
      });
      st.closed = new Promise((r) => (st._close = r));
      conns.set(`${String(local)}|${formatIp(remoteB)}|${String(dport)}`, st);
      sendTcp(st, { seq: 1000, ackn: 0, syn: true, mss: 1460 });
      return makeHandle(st);
    },
    /** Passive echo listener: every payload byte is written straight back. */
    /** @param {number} port */
    listen(port) {
      listeners.set(port, { echo: true });
    },
    /** @param {number} port */
    listenUdp(port) {
      udpListeners.add(port);
    },
    /** @param {{dst:string,dport:number,sport?:number}} options */
    udpEcho({ dst, dport, sport }) {
      const local = sport || 49000 + Math.floor(Math.random() * 5000);
      const reply = new Promise((resolve) => udpPending.set(local, resolve));
      sendUdp(parseIpv6Text(dst), local, dport, new TextEncoder().encode("udp-echo"));
      return reply;
    },
    /** Send one real ICMPv6 echo request and resolve true on its matching reply. */
    /** @param {{dst:string,timeoutMs?:number}} options */
    ping({ dst, timeoutMs = 2000 }) {
      const identifier = 0xcb06;
      const sequence = 1 + Math.floor(Math.random() * 0xfffe);
      const data = new Uint8Array(12);
      data[0] = identifier >> 8;
      data[1] = identifier & 0xff;
      data[2] = sequence >> 8;
      data[3] = sequence & 0xff;
      data.set(new TextEncoder().encode("guest-v6"), 4);
      const key = `${String(identifier)}:${String(sequence)}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          icmpPending.delete(key);
          resolve(false);
        }, timeoutMs);
        icmpPending.set(key, (ok) => {
          clearTimeout(timer);
          resolve(ok);
        });
        icmpTo(parseIpv6Text(dst), ICMPV6_ECHO_REQUEST, data, 64);
      });
    },
    /** All connection states (for asserting SYN/ACK-then-FIN shapes). */
    conns,
  };
}
