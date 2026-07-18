// dns.ts — a minimal DNS A-record client for forwarding guest lookups over the
// wan uplink. lwIP's DNS server (10.0.2.1) stays authoritative for local `.cb`
// names; anything it doesn't know is turned into a query here, sent as one Wisp
// UDP datagram to a public resolver (:53), and the first A answer is returned.
//
// A-records only: AAAA lookups fall through to NXDOMAIN so the guest retries
// with A (egress is IPv4). Pure/headless — `bun test` covers encode + parse.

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

/** Build a standard recursive A query for `name`. */
export function encodeQuery(name: string, id = 0): Uint8Array {
  const qname = encodeName(name);
  const buf = new Uint8Array(12 + qname.length + 4);
  const view = new DataView(buf.buffer);
  view.setUint16(0, id);
  view.setUint16(2, 0x0100); // flags: RD (recursion desired)
  view.setUint16(4, 1); // qdcount
  // ancount / nscount / arcount stay 0
  buf.set(qname, 12);
  const o = 12 + qname.length;
  view.setUint16(o, 1); // QTYPE  = A
  view.setUint16(o + 2, 1); // QCLASS = IN
  return buf;
}

/** Advance past a (possibly compressed) name, returning the offset after it. */
function skipName(resp: Uint8Array, offset: number): number {
  let o = offset;
  for (;;) {
    if (o >= resp.length) return resp.length;
    const b = resp[o];
    if (b === 0) return o + 1;
    if ((b & 0xc0) === 0xc0) return o + 2; // a compression pointer ends the name
    o += b + 1;
  }
}

export interface DnsAnswer {
  ip: string;
  ttl: number;
}

/** Return the first A record in a DNS response, or null. Tolerant of malformed data. */
export function parseFirstA(resp: Uint8Array): DnsAnswer | null {
  try {
    const view = new DataView(resp.buffer, resp.byteOffset, resp.byteLength);
    const qdcount = view.getUint16(4);
    const ancount = view.getUint16(6);

    let o = 12;
    for (let i = 0; i < qdcount; i++) {
      o = skipName(resp, o);
      o += 4; // QTYPE + QCLASS
    }
    for (let i = 0; i < ancount; i++) {
      o = skipName(resp, o);
      if (o + 10 > resp.length) return null;
      const type = view.getUint16(o);
      const ttl = view.getUint32(o + 4);
      const rdlength = view.getUint16(o + 8);
      o += 10;
      if (type === 1 && rdlength === 4 && o + 4 <= resp.length) {
        return { ip: `${resp[o]}.${resp[o + 1]}.${resp[o + 2]}.${resp[o + 3]}`, ttl };
      }
      o += rdlength;
    }
    return null;
  } catch {
    return null;
  }
}
