// dns.ts — a minimal DNS A/AAAA client for forwarding guest lookups over the
// wan uplink. lwIP's DNS server (10.0.2.1) stays authoritative for local records
// (default `*.internal`); unknown names forward here as a Wisp UDP datagram to
// a public resolver (:53), and the first A or AAAA answer is returned.
// Pure/headless — `bun test` covers encode + parse.

/** Encode a domain name as a sequence of length-prefixed labels + a root zero. */
function encodeName(name: string): Uint8Array {
  const trimmed = name.replace(/\.$/, "");
  const bytes: number[] = [];
  if (trimmed.length) {
    const encoder = new TextEncoder();
    for (const label of trimmed.split(".")) {
      const enc = encoder.encode(label);
      bytes.push(enc.length, ...enc);
    }
  }
  bytes.push(0);
  return new Uint8Array(bytes);
}

export const DNS_TYPE_A = 1;
export const DNS_TYPE_AAAA = 28;

/** Build a standard recursive query for `name` (A by default, or AAAA). */
export function encodeQuery(name: string, id = 0, type: number = DNS_TYPE_A): Uint8Array {
  const qname = encodeName(name);
  const buf = new Uint8Array(12 + qname.length + 4);
  const view = new DataView(buf.buffer);
  view.setUint16(0, id);
  view.setUint16(2, 0x0100); // flags: RD (recursion desired)
  view.setUint16(4, 1); // qdcount
  // ancount / nscount / arcount stay 0
  buf.set(qname, 12);
  const o = 12 + qname.length;
  view.setUint16(o, type); // QTYPE
  view.setUint16(o + 2, 1); // QCLASS = IN
  return buf;
}

/** Advance past a (possibly compressed) name, returning the offset after it. */
function skipName(resp: Uint8Array, offset: number): number {
  let o = offset;
  for (;;) {
    if (o >= resp.length) return resp.length;
    const b = resp[o];
    if (b === undefined) return resp.length;
    if (b === 0) return o + 1;
    if ((b & 0xc0) === 0xc0) return o + 2; // a compression pointer ends the name
    o += b + 1;
  }
}

import { formatIp } from "./codecs.ts";

export interface DnsAnswer {
  ip: string;
  ttl: number;
  /** 1 = A, 28 = AAAA */
  type: number;
}

/** Return the first A or AAAA record in a DNS response, or null. Tolerant of malformed data. */
export function parseFirstAddress(resp: Uint8Array, prefer: number = DNS_TYPE_A): DnsAnswer | null {
  try {
    const view = new DataView(resp.buffer, resp.byteOffset, resp.byteLength);
    const qdcount = view.getUint16(4);
    const ancount = view.getUint16(6);

    let o = 12;
    for (let i = 0; i < qdcount; i++) {
      o = skipName(resp, o);
      o += 4; // QTYPE + QCLASS
    }
    let fallback: DnsAnswer | null = null;
    for (let i = 0; i < ancount; i++) {
      o = skipName(resp, o);
      if (o + 10 > resp.length) return fallback;
      const type = view.getUint16(o);
      const ttl = view.getUint32(o + 4);
      const rdlength = view.getUint16(o + 8);
      o += 10;
      if (type === DNS_TYPE_A && rdlength === 4 && o + 4 <= resp.length) {
        const ans: DnsAnswer = {
          ip: `${String(resp[o])}.${String(resp[o + 1])}.${String(resp[o + 2])}.${String(resp[o + 3])}`,
          ttl,
          type,
        };
        if (prefer === DNS_TYPE_A) return ans;
        fallback ??= ans;
      } else if (type === DNS_TYPE_AAAA && rdlength === 16 && o + 16 <= resp.length) {
        const ans: DnsAnswer = {
          ip: formatIp(resp.subarray(o, o + 16)),
          ttl,
          type,
        };
        if (prefer === DNS_TYPE_AAAA) return ans;
        fallback ??= ans;
      }
      o += rdlength;
    }
    return fallback;
  } catch {
    return null;
  }
}

/** Return the first A record in a DNS response, or null. */
export function parseFirstA(resp: Uint8Array): DnsAnswer | null {
  const a = parseFirstAddress(resp, DNS_TYPE_A);
  return a && a.type === DNS_TYPE_A ? a : null;
}

/** Return the first AAAA record, or null. */
export function parseFirstAAAA(resp: Uint8Array): DnsAnswer | null {
  const a = parseFirstAddress(resp, DNS_TYPE_AAAA);
  return a && a.type === DNS_TYPE_AAAA ? a : null;
}
