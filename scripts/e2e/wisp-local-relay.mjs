#!/usr/bin/env bun
// wisp-local-relay.mjs — a minimal, REAL Wisp v1 relay for the networking e2e
// scripts (issue #711). It exists because the in-browser WebSocket cannot reach
// a public Wisp relay from the CI/agent sandbox (Chromium's egress is confined
// to localhost + the agent proxy, which resets the WS upgrade), while bun/node
// have direct outbound TCP. So the browser talks to THIS relay over
// ws://127.0.0.1:<port> (localhost, unproxied), and the relay does the real
// internet I/O — the only substitution in the whole guest→winsock/MacTCP→
// hostConnect→lwIP→Wisp-client→relay→internet chain is the relay ENDPOINT, which
// is exactly the seam sdk/system/vnet/internal/wan/providers.ts abstracts.
//
// It speaks Wisp v1 (https://github.com/MercuryWorkshop/wisp-protocol): the same
// wire format sdk/system/vnet/internal/wan/wisp-client.ts encodes. TCP streams are forwarded to a
// real node socket; UDP streams to port 53 are answered as DNS (node's resolver
// synthesizes the A record — raw UDP egress is blocked in the sandbox, so we
// don't forward the datagram, we answer it).
//
// Run:  bun scripts/e2e/wisp-local-relay.mjs [--port 0]
// Prints "RELAY LISTENING <port>" once ready, then serves until killed.

/** @import * as NetTypes from "node:net" */
/** @import * as BunTypes from "bun" */
/** @typedef {{dns:true,tcp:boolean}} DnsStream */
/** @typedef {{udp:true,host:string,port:number}} UdpStream */
/** @typedef {{sock:NetTypes.Socket|null,pending:Buffer[],port:number,raw?:NetTypes.Socket,defer?:boolean,opening?:boolean,ip?:string,peek?:Buffer}} TcpStream */
/** @typedef {DnsStream|UdpStream|TcpStream} RelayStream */
/** @typedef {{streams:Map<number,RelayStream>}} RelayData */
import net from "node:net";
import { lookup } from "node:dns";

// The sandbox intercepts ALL direct outbound TCP (both :80 and :443 answer
// "426 Upgrade Required") and only egresses via the agent proxy's CONNECT
// tunnel. So a TCP stream is opened through HTTPS_PROXY when set (the sandbox /
// CI case), falling back to a direct socket when it isn't (a real deploy / a
// host with open egress). Either way the caller gets a live duplex socket to
// the real target — the relay never inspects the bytes.
const PROXY = process.env.HTTPS_PROXY || process.env.https_proxy || "";

// Fake-DNS map. The vnet path resolves a name to an IP (hostResolve) BEFORE it
// opens the TCP stream, so by the time a CONNECT frame reaches this relay the
// hostname is gone — we only see the IP. But the agent proxy is a Host-checking
// MITM: it 403s a `CONNECT <ip>:80` whose tunneled request carries
// `Host: example.com`. So the relay's DNS hands out a SYNTHETIC address from
// 198.18.0.0/15 (the IANA benchmarking range — non-routable, and outside pc's
// 10.0.2.0/24 LAN so lwIP routes it out wan0) and remembers name↔synthetic. When
// a TCP stream then targets that synthetic IP, we recover the real hostname and
// give the proxy `CONNECT <hostname>:<port>` — so Host matches and any protocol
// (not just HTTP) works. Real Wisp relays don't need this; it exists only to
// satisfy the sandbox proxy's Host check.
/** @type {Map<string,string>} */
const nameBySynth = new Map();
/** @type {Map<string,string>} */
const synthByName = new Map();
let synthCounter = 1;

// Optional static IP→host seeding (RELAY_STATIC_MAP="1.2.3.4=example.com,...").
// A guest that connects by a hard IP (no DNR/DNS — the Executor MacTCP self-test)
// is otherwise routed via the Host-header peek, which DEFERS the upstream connect
// until the first request byte. That deferral delays the (optimistic) SYN-ACK
// enough that the guest retransmits its SYN, the slirp opens a second Wisp
// stream, and the first response segment is dropped. Pre-seeding the map lets the
// relay connect IMMEDIATELY on CONNECT (like a DNS-resolved target), so there is
// no deferral, no SYN retransmit, and the full response arrives in order.
for (const pair of (process.env.RELAY_STATIC_MAP || "").split(",")) {
  const [ip, host] = pair.split("=");
  if (ip && host) {
    nameBySynth.set(ip.trim(), host.trim());
    synthByName.set(host.trim().toLowerCase(), ip.trim());
  }
}
/** @param {string} name */
function synthFor(name) {
  const key = name.toLowerCase();
  let ip = synthByName.get(key);
  if (!ip) {
    const n = synthCounter++;
    ip = `198.18.${String((n >> 8) & 0x7f)}.${String(n & 0xff)}`; // 198.18.0.0/15
    synthByName.set(key, ip);
    nameBySynth.set(ip, key);
  }
  return ip;
}

/** @param {string} host @param {number} port @param {(socket:NetTypes.Socket)=>void} onReady @param {(error:Error)=>void} onFail */
function connectTcp(host, port, onReady, onFail) {
  const realHost = nameBySynth.get(host) || host; // recover the hostname for the proxy
  if (!PROXY) {
    const s = net.connect({ host: realHost, port }, () => {
      onReady(s);
    });
    s.on("error", onFail);
    return s;
  }
  const px = new URL(PROXY);
  const s = net.connect({ host: px.hostname, port: Number(px.port) || 80 }, () => {
    let auth = "";
    if (px.username) {
      const cred = decodeURIComponent(px.username) + ":" + decodeURIComponent(px.password);
      auth = "Proxy-Authorization: Basic " + Buffer.from(cred).toString("base64") + "\r\n";
    }
    s.write(
      `CONNECT ${realHost}:${String(port)} HTTP/1.1\r\nHost: ${realHost}:${String(port)}\r\n${auth}\r\n`,
    );
  });
  let hdr = "";
  /** @param {Buffer} d */
  const onHdr = (d) => {
    hdr += d.toString("latin1");
    const i = hdr.indexOf("\r\n\r\n");
    if (i < 0) return;
    s.removeListener("data", onHdr);
    const line = hdr.split("\r\n")[0];
    if (/ 200 /.test(line)) {
      // Any bytes the proxy already sent past the header belong to the tunnel.
      const extra = Buffer.from(hdr.slice(i + 4), "latin1");
      onReady(s);
      if (extra.length) s.emit("data", extra);
    } else {
      onFail(new Error("proxy CONNECT: " + (line ?? "")));
      s.destroy();
    }
  };
  s.on("data", onHdr);
  s.on("error", onFail);
  return s;
}

const WISP = { CONNECT: 0x01, DATA: 0x02, CONTINUE: 0x03, CLOSE: 0x04 };
const STREAM = { TCP: 0x01, UDP: 0x02 };
const argPort = (() => {
  const i = process.argv.indexOf("--port");
  return i > 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : 0;
})();
const DEBUG = process.env.RELAY_DEBUG === "1";
/** @param {...unknown} a */
const dbg = (...a) => {
  if (DEBUG) console.error("[relay]", ...a);
};

// Open the upstream TCP tunnel for a stream and wire it to the WebSocket. On
// ready it flushes any DATA the guest already sent (buffered in entry.pending).
/** @param {BunTypes.ServerWebSocket<RelayData>} ws @param {Map<number,RelayStream>} streams @param {number} id @param {TcpStream} entry @param {string} host */
function openTcp(ws, streams, id, entry, host) {
  const sock = connectTcp(
    host,
    entry.port,
    (s) => {
      entry.sock = s;
      s.on("data", (d) => {
        if (typeof d === "string") throw new Error("Relay TCP sockets require byte data");
        dbg("resp", id, d.length, "b:", JSON.stringify(d.subarray(0, 24).toString("latin1")));
        try {
          ws.sendBinary(encodeData(id, d));
        } catch {}
      });
      s.on("close", () => {
        try {
          ws.sendBinary(encodeClose(id, 0x02));
        } catch {}
        streams.delete(id);
      });
      s.on("error", (_e) => {
        try {
          ws.sendBinary(encodeClose(id, 0x03));
        } catch {}
        streams.delete(id);
      });
      for (const p of entry.pending) s.write(p);
      entry.pending = [];
    },
    () => {
      try {
        ws.sendBinary(encodeClose(id, 0x03));
      } catch {}
      streams.delete(id);
    },
  );
  entry.raw = sock;
}

/** @param {Uint8Array} buf @param {number} off */
function u32le(buf, off) {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}
/** @param {number} id @param {Uint8Array} data */
function encodeData(id, data) {
  const f = new Uint8Array(5 + data.length);
  const v = new DataView(f.buffer);
  v.setUint8(0, WISP.DATA);
  v.setUint32(1, id, true);
  f.set(data, 5);
  return f;
}
/** @param {number} id @param {number} reason */
function encodeClose(id, reason) {
  const f = new Uint8Array(6);
  const v = new DataView(f.buffer);
  v.setUint8(0, WISP.CLOSE);
  v.setUint32(1, id, true);
  v.setUint8(5, reason);
  return f;
}
/** @param {number} id @param {number} remaining */
function encodeContinue(id, remaining) {
  const f = new Uint8Array(9);
  const v = new DataView(f.buffer);
  v.setUint8(0, WISP.CONTINUE);
  v.setUint32(1, id, true);
  v.setUint32(5, remaining, true);
  return f;
}

// --- Minimal DNS: read the first question's QNAME, resolve it, synthesize an
// A-record answer. Only QTYPE=A (1) is answered with an address; anything else
// gets an empty (ancount=0) answer so the resolver falls through cleanly.
/** @param {Uint8Array} buf @param {number} off */
function parseQName(buf, off) {
  const parts = [];
  let p = off;
  while (buf[p] !== 0) {
    const len = buf[p];
    if (len === undefined || p + 1 + len > buf.length) throw new Error("Truncated DNS label");
    if ((len & 0xc0) === 0xc0) break; // compression pointer (not expected in a query)
    parts.push(Buffer.from(buf.subarray(p + 1, p + 1 + len)).toString("latin1"));
    p += 1 + len;
  }
  return { name: parts.join("."), end: p + 1 };
}
/** @param {Uint8Array} query @param {string|null} ip */
function buildDnsAnswer(query, ip) {
  const q = Buffer.from(query);
  const { end } = parseQName(q, 12);
  const qtype = q.readUInt16BE(end);
  const questionLen = end + 4 - 12; // qname + qtype + qclass
  const header = Buffer.alloc(12);
  q.copy(header, 0, 0, 2); // transaction id
  header.writeUInt16BE(0x8180, 2); // QR=1 RD=1 RA=1, no error
  header.writeUInt16BE(1, 4); // qdcount
  header.writeUInt16BE(ip && qtype === 1 ? 1 : 0, 6); // ancount
  const question = q.subarray(12, 12 + questionLen);
  if (!ip || qtype !== 1) return Buffer.concat([header, question]);
  const ans = Buffer.alloc(16);
  ans.writeUInt16BE(0xc00c, 0); // pointer to the qname at offset 12
  ans.writeUInt16BE(1, 2); // type A
  ans.writeUInt16BE(1, 4); // class IN
  ans.writeUInt32BE(60, 6); // TTL
  ans.writeUInt16BE(4, 10); // rdlength
  ip.split(".").forEach((o, i) => (ans[12 + i] = Number(o)));
  return Buffer.concat([header, question, ans]);
}

/** @type {BunTypes.WebSocketHandler<RelayData>} */
const websocket = {
  open(ws) {
    // Advertise a generous initial window for future streams (stream 0).
    ws.sendBinary(encodeContinue(0, 1024));
    dbg("ws open");
  },
  message(ws, message) {
    const buf = typeof message === "string" ? Buffer.from(message) : message;
    if (buf.length < 5) return;
    const type = buf[0];
    const id = u32le(buf, 1);
    const payload = buf.subarray(5);
    const streams = ws.data.streams;

    if (type === WISP.CONNECT) {
      const streamType = payload[0];
      const port = payload[1] | (payload[2] << 8);
      const host = Buffer.from(payload.subarray(3)).toString("latin1");
      // DNS (port 53) is answered by the relay itself — node's dns.lookup
      // synthesizes the A record. Raw UDP egress is blocked in the sandbox,
      // and the agent proxy won't CONNECT to :53, so neither a UDP forward nor
      // a TCP tunnel would reach a resolver. `tcp` flags DNS-over-TCP (the
      // vnet path, dnsQueryOverStack) vs. DNS-over-UDP (2-byte length prefix
      // vs. bare message).
      if (port === 53) {
        dbg("CONNECT dns", id, streamType === STREAM.UDP ? "udp" : "tcp", host);
        streams.set(id, { dns: true, tcp: streamType === STREAM.TCP });
        return;
      }
      if (streamType === STREAM.UDP) {
        dbg("CONNECT udp", id, host, port);
        streams.set(id, { udp: true, host, port });
        return;
      }
      dbg("CONNECT tcp", id, host, port);
      /** @type {TcpStream} */
      const entry = { sock: null, pending: [], port };
      streams.set(id, entry);
      if (nameBySynth.has(host)) {
        // Known via the relay's fake-DNS — open immediately with the mapped
        // hostname (connectTcp recovers it).
        openTcp(ws, streams, id, entry, host);
      } else {
        // A literal IP with no fake-DNS mapping (e.g. a guest that used a hard
        // IP, or a MacTCP app without DNR). Defer the connect until the first
        // DATA so a `Host:` header can name the real target for the proxy —
        // otherwise the Host-checking agent proxy 403s a CONNECT to a bare IP.
        entry.defer = true;
        entry.ip = host;
        entry.peek = Buffer.alloc(0);
      }
    } else if (type === WISP.DATA) {
      const s = streams.get(id);
      if (!s) return;
      if ("dns" in s) {
        // DNS-over-TCP frames a 2-byte big-endian length before the message
        // (the vnet dnsQueryOverStack path); DNS-over-UDP sends the bare
        // message. Resolve the QNAME and answer in the same framing.
        const q = Buffer.from(payload);
        const msg = s.tcp ? q.subarray(2) : q;
        const { name } = parseQName(msg, 12);
        // Answer with a SYNTHETIC address (see synthFor): the TCP handler maps
        // it back to `name` so the proxy CONNECT carries the hostname. We still
        // verify the name really resolves (so a bad name yields NXDOMAIN, as a
        // real resolver would), but hand back the synthetic, not the real IP.
        lookup(name, { family: 4 }, (err) => {
          const addr = err ? null : synthFor(name);
          const ans = buildDnsAnswer(msg, addr);
          dbg("DNS", name, "->", addr || "NXDOMAIN");
          let out = ans;
          if (s.tcp) {
            out = Buffer.alloc(2 + ans.length);
            out.writeUInt16BE(ans.length, 0);
            ans.copy(out, 2);
          }
          try {
            ws.sendBinary(encodeData(id, out));
          } catch {}
        });
        return;
      }
      if ("udp" in s) return; // non-DNS UDP not needed by the e2e
      const bytes = Buffer.from(payload);
      if (s.defer && !s.opening) {
        if (!s.peek || !s.ip) throw new Error("Deferred TCP stream has no host buffer");
        // Accumulate until we can read a Host: header (or give up peeking).
        s.pending.push(bytes);
        s.peek = Buffer.concat([s.peek, bytes]);
        const text = s.peek.toString("latin1");
        const m = /\r\nhost:\s*([^\r\n:]+)/i.exec(text) || /^host:\s*([^\r\n:]+)/i.exec(text);
        if (m || s.peek.length > 4096) {
          s.opening = true;
          const target = m ? m[1].trim() : s.ip; // real host from Host:, else the bare IP
          dbg(
            "deferred TCP open",
            id,
            "->",
            target,
            s.port,
            m ? "(via Host header)" : "(no host hdr)",
          );
          openTcp(ws, streams, id, s, target);
        }
      } else if (s.sock) {
        s.sock.write(bytes);
      } else {
        s.pending.push(bytes); // tunnel still opening — queue
      }
      try {
        ws.sendBinary(encodeContinue(id, 1024));
      } catch {} // replenish window
    } else if (type === WISP.CLOSE) {
      const s = streams.get(id);
      if (s && "sock" in s && s.sock) s.sock.destroy();
      else if (s && "raw" in s && s.raw) s.raw.destroy();
      streams.delete(id);
    }
  },
  close(ws) {
    for (const s of ws.data.streams.values()) if ("sock" in s && s.sock) s.sock.destroy();
    ws.data.streams.clear();
    dbg("ws close");
  },
};
const server = Bun.serve({
  port: argPort,
  hostname: "127.0.0.1",
  fetch(req, srv) {
    /** @type {Map<number,RelayStream>} */
    const streams = new Map();
    if (srv.upgrade(req, { data: { streams } })) return;
    return new Response("wisp v1 relay (e2e)");
  },
  websocket,
});

console.log("RELAY LISTENING", server.port);
