// NetBIOS-over-TCP/UDP ([RFC1001] / [RFC1002]) and CIFS Browser Protocol ([MS-BRWS]):
// - NetBIOS first-level / second-level name encoding ([RFC1002] §4.1)
// - NBT Session Service framing (TCP :139, [RFC1002] §4.3) & Direct TCP framing (TCP :445, [MS-SMB2] §2.1)
// - NBNS Name Query / Positive Response & Node Status Request/Response (UDP :137, [RFC1002] §4.2)
// - NetBIOS Datagram Service (UDP :138, [RFC1002] §4.4)
// - CIFS Browser frames over \MAILSLOT\BROWSE ([MS-BRWS] §2.2)

import { concatBytes, decodeOem, encodeOem, u8 } from "./types.ts";

// ── NetBIOS Name Encoding ([RFC1002] §4.1 & [RFC1001] §14.1) ───────────────

/** Common NetBIOS 16th-byte service suffix values. */
export const NB_SUFFIX = {
  /** Workstation Service (<computer>[0x00]) or Workgroup (<group>[0x00]). */
  WORKSTATION: 0x00,
  /** Master Browser group name (\x01\x02__MSBROWSE__\x02[0x01]). */
  MSBROWSE: 0x01,
  /** Local Master Browser (<workgroup>[0x1D]). */
  LOCAL_MASTER_BROWSER: 0x1d,
  /** Browser Service Elections (<workgroup>[0x1E]). */
  BROWSER_ELECTION: 0x1e,
  /** File Server Service (<computer>[0x20]). */
  FILE_SERVER: 0x20,
} as const;

/** Normalize a computer/workgroup name into a valid 1..15-char uppercase NetBIOS label. */
export function toNetBiosName(raw: string, fallback = "YORE"): string {
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9\-_]/g, "")
    .slice(0, 15);
  return cleaned || fallback;
}

/**
 * [RFC1002] Section 4.1 NAME FORMAT:
 *
 * "Each label is represented as a one octet length field followed by that number
 * of octets. Since every domain name ends with the null label of the root, a
 * compressed domain name is terminated by a length byte of zero."
 *
 * "The following is the uncompressed representation of the NetBIOS name 'FRED ',
 * which is the 4 ASCII characters, F, R, E, D, followed by 12 space characters
 * (0x20). ... EGFCEFEECACACACACACACACACACACACA"
 *
 * Each of the 16 octets (15 space-padded uppercase ASCII bytes + 1 suffix byte)
 * is split into two 4-bit nibbles, each added to 0x41 ('A').
 */
export function encodeNetBiosName(name: string, suffix: number, raw16?: Uint8Array): Uint8Array {
  const padded = new Uint8Array(16);
  if (raw16 && raw16.length === 16) {
    padded.set(raw16, 0);
  } else {
    padded.fill(0x20); // space padded
    const upper = name.toUpperCase();
    const len = Math.min(15, upper.length);
    for (let i = 0; i < len; i++) padded[i] = upper.charCodeAt(i) & 0xff;
    padded[15] = suffix & 0xff;
  }

  // Length byte 0x20 (32 encoded chars) + 32 chars + root null label 0x00 = 34 bytes
  const out = new Uint8Array(34);
  out[0] = 0x20;
  for (let i = 0; i < 16; i++) {
    const b = u8(padded, i);
    out[1 + i * 2] = 0x41 + ((b >> 4) & 0x0f);
    out[2 + i * 2] = 0x41 + (b & 0x0f);
  }
  out[33] = 0x00;
  return out;
}

export interface DecodedNetBiosName {
  readonly name: string;
  readonly suffix: number;
  readonly raw16: Uint8Array;
  readonly scope: string;
  readonly nextOffset: number;
}

/**
 * Decode a second-level encoded NetBIOS name starting at `offset` ([RFC1002] §4.1).
 * Handles DNS compression pointers (top two bits 0xC0) when referenced in a packet.
 */
export function decodeNetBiosName(bytes: Uint8Array, offset: number): DecodedNetBiosName | null {
  if (offset >= bytes.length) return null;
  let pos = offset;
  let jumped = false;
  let nextOffset = offset;
  let jumps = 0;

  // Read first label (must be 32 encoded octets for a NetBIOS name)
  while (pos < bytes.length && (u8(bytes, pos) & 0xc0) === 0xc0) {
    if (++jumps > 8 || pos + 1 >= bytes.length) return null;
    if (!jumped) nextOffset = pos + 2;
    jumped = true;
    pos = ((u8(bytes, pos) & 0x3f) << 8) | u8(bytes, pos + 1);
  }
  if (pos >= bytes.length || bytes[pos] !== 0x20) return null;
  pos++;
  if (pos + 32 > bytes.length) return null;

  const raw16 = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    const hi = u8(bytes, pos + i * 2) - 0x41;
    const lo = u8(bytes, pos + i * 2 + 1) - 0x41;
    if (hi < 0 || hi > 15 || lo < 0 || lo > 15) return null;
    raw16[i] = (hi << 4) | lo;
  }
  pos += 32;

  // Read optional scope labels until root null label (0x00)
  const scopeParts: string[] = [];
  for (;;) {
    if (pos >= bytes.length) return null;
    const len = u8(bytes, pos);
    if (len === 0) {
      pos++;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (++jumps > 8 || pos + 1 >= bytes.length) return null;
      if (!jumped) nextOffset = pos + 2;
      jumped = true;
      pos = ((len & 0x3f) << 8) | u8(bytes, pos + 1);
      continue;
    }
    if ((len & 0xc0) !== 0 || pos + 1 + len > bytes.length) return null;
    scopeParts.push(decodeOem(bytes.subarray(pos + 1, pos + 1 + len)));
    pos += 1 + len;
  }
  if (!jumped) nextOffset = pos;

  const suffix = u8(raw16, 15);
  // Trim trailing spaces (0x20) and NULs from the 15-byte base name
  let end = 15;
  while (end > 0 && (raw16[end - 1] === 0x20 || raw16[end - 1] === 0x00)) end--;
  const name = decodeOem(raw16.subarray(0, end));
  return { name, suffix, raw16, scope: scopeParts.join("."), nextOffset };
}

// ── NBT Session Service & Direct TCP Framing ([RFC1002] §4.3, [MS-SMB2] §2.1) ─

/**
 * [RFC1002] Section 4.3.1 GENERAL FORMAT OF SESSION PACKETS:
 *
 * "Session Packet Types (in hexidecimal):
 *    00 - SESSION MESSAGE
 *    81 - SESSION REQUEST
 *    82 - POSITIVE SESSION RESPONSE
 *    83 - NEGATIVE SESSION RESPONSE
 *    84 - RETARGET SESSION RESPONSE
 *    85 - SESSION KEEP ALIVE"
 */
export const NBT_SESSION_TYPE = {
  MESSAGE: 0x00,
  REQUEST: 0x81,
  POSITIVE_RESPONSE: 0x82,
  NEGATIVE_RESPONSE: 0x83,
  RETARGET_RESPONSE: 0x84,
  KEEP_ALIVE: 0x85,
} as const;

export interface NbtSessionFrame {
  readonly type: number;
  readonly payload: Uint8Array;
}

/**
 * [MS-SMB2] Section 2.1 Transport (Direct TCP :445):
 * 1-byte zero (0x00) + 3-byte big-endian message length.
 *
 * [RFC1002] Section 4.3.1 (NetBIOS Session Service :139):
 * 1-byte TYPE + 1-byte FLAGS (bit 0 = length extension) + 2-byte big-endian LENGTH.
 * Notice that for TYPE = 0x00 and length < 128 KiB, both encodings are identical;
 * for Direct TCP :445, all 3 bytes carry the 24-bit big-endian length.
 */
export function encodeDirectTcpFrame(payload: Uint8Array): Uint8Array {
  const len = payload.length;
  const out = new Uint8Array(4 + len);
  out[0] = 0x00;
  out[1] = (len >>> 16) & 0xff;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  out.set(payload, 4);
  return out;
}

/**
 * Encode an [RFC1002] §4.3.1 NetBIOS Session Service packet.
 */
export function encodeNbtSessionPacket(
  type: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const len = payload.length;
  const out = new Uint8Array(4 + len);
  out[0] = type & 0xff;
  // "E (bit 7): Length extension, used as an additional, high-order bit on the LENGTH field."
  out[1] = (len >>> 16) & 0x01;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  if (len) out.set(payload, 4);
  return out;
}

/**
 * [RFC1002] Section 4.3.2 SESSION REQUEST PACKET:
 * TYPE=0x81, TRAILER = CALLED NAME (34 bytes) || CALLING NAME (34 bytes).
 */
export function encodeNbtSessionRequest(calledName: string, callingName: string): Uint8Array {
  return encodeNbtSessionPacket(
    NBT_SESSION_TYPE.REQUEST,
    concatBytes(
      encodeNetBiosName(calledName, NB_SUFFIX.FILE_SERVER),
      encodeNetBiosName(callingName, NB_SUFFIX.WORKSTATION),
    ),
  );
}

/** Parse CALLED NAME and CALLING NAME from an [RFC1002] §4.3.2 SESSION REQUEST trailer. */
export function parseNbtSessionRequest(payload: Uint8Array): {
  readonly called: DecodedNetBiosName;
  readonly calling: DecodedNetBiosName;
} | null {
  const called = decodeNetBiosName(payload, 0);
  if (!called) return null;
  const calling = decodeNetBiosName(payload, called.nextOffset);
  if (!calling) return null;
  return { called, calling };
}

/**
 * Streaming TCP frame reader supporting both Direct TCP (:445, 24-bit length)
 * and NetBIOS Session Service (:139, TYPE + 17-bit length), with an upper size
 * bound (`maxMessageBytes`) to defend against untrusted guests.
 */
export class SmbStreamFramer {
  #buf: Uint8Array = new Uint8Array(0);
  /** What waits in `#buf` is from here ... */
  #start = 0;
  /** ... to here. */
  #end = 0;
  readonly #directTcp: boolean;
  /** The longest frame that is taken. */
  maxBytes: number;

  constructor(opts: { readonly directTcp: boolean; readonly maxBytes?: number }) {
    this.#directTcp = opts.directTcp;
    this.maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  }

  /** How many bytes wait: whole frames, and the beginning of one. */
  get held(): number {
    return this.#end - this.#start;
  }

  /** Feed newly arrived TCP bytes and return every complete frame ready now. */
  push(chunk: Uint8Array): NbtSessionFrame[] {
    this.add(chunk);
    const out: NbtSessionFrame[] = [];
    for (let frame = this.next(); frame; frame = this.next()) out.push(frame);
    return out;
  }

  /** Keeps newly arrived TCP bytes for `next`. */
  add(chunk: Uint8Array): void {
    const needed = this.held + chunk.length;
    if (this.#end + chunk.length > this.#buf.length) {
      if (needed <= this.#buf.length / 2) this.#buf.copyWithin(0, this.#start, this.#end);
      else {
        // Twice as much each time: many small pieces are not copied over and over.
        const larger = new Uint8Array(Math.max(needed, this.held * 2));
        larger.set(this.#buf.subarray(this.#start, this.#end));
        this.#buf = larger;
      }
      this.#end = this.held;
      this.#start = 0;
    }
    this.#buf.set(chunk, this.#end);
    this.#end += chunk.length;
  }

  /** Takes the next complete frame; null while none is there. */
  next(): NbtSessionFrame | null {
    if (this.held < 4) return null;
    const [at, buf] = [this.#start, this.#buf];
    const high = this.#directTcp ? u8(buf, at + 1) : u8(buf, at + 1) & 0x01;
    const len = (high << 16) | (u8(buf, at + 2) << 8) | u8(buf, at + 3);
    if (len > this.maxBytes) {
      throw new RangeError(
        `SMB transport frame length ${String(len)} exceeds ${String(this.maxBytes)}`,
      );
    }
    if (this.held < 4 + len) return null;
    const frame = { type: u8(buf, at), payload: buf.slice(at + 4, at + 4 + len) };
    this.#start += 4 + len;
    if (!this.held) this.clear();
    return frame;
  }

  /** Forgets what waits. */
  clear(): void {
    this.#buf = new Uint8Array(0);
    this.#start = this.#end = 0;
  }
}

// ── NBNS (UDP :137, [RFC1002] §4.2) ────────────────────────────────────────

export const NBNS_TYPE = {
  /** [RFC1002] §4.2.12: NB (0x0020) — NetBIOS general Name Service RR */
  NB: 0x0020,
  /** [RFC1002] §4.2.17: NBSTAT (0x0021) — NetBIOS NODE STATUS RR */
  NBSTAT: 0x0021,
} as const;

export const NBNS_CLASS_IN = 0x0001;

export interface NbnsQuery {
  readonly trnId: number;
  readonly flags: number;
  readonly opcode: number;
  readonly isResponse: boolean;
  readonly questionName: DecodedNetBiosName;
  readonly questionType: number;
  readonly questionClass: number;
}

/** Parse an NBNS Name Query ([RFC1002] §4.2.12) or Node Status Request (§4.2.17). */
export function parseNbnsQuery(packet: Uint8Array): NbnsQuery | null {
  if (packet.length < 12) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const trnId = dv.getUint16(0, false);
  const flags = dv.getUint16(2, false);
  const isResponse = (flags & 0x8000) !== 0;
  const opcode = (flags >>> 11) & 0x0f;
  const qdCount = dv.getUint16(4, false);
  if (qdCount < 1) return null;
  const questionName = decodeNetBiosName(packet, 12);
  if (!questionName || questionName.nextOffset + 4 > packet.length) return null;
  const questionType = dv.getUint16(questionName.nextOffset, false);
  const questionClass = dv.getUint16(questionName.nextOffset + 2, false);
  return { trnId, flags, opcode, isResponse, questionName, questionType, questionClass };
}

function parseIpv4Bytes(ip: string): Uint8Array {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new RangeError(`invalid IPv4 address: ${ip}`);
  }
  return Uint8Array.from(parts);
}

/**
 * [RFC1002] Section 4.2.13 POSITIVE NAME QUERY RESPONSE:
 *
 * - Header: NAME_TRN_ID, flags = 0x8500 (R=1, OPCODE=0, AA=1, TC=0, RD=1, RA=0, B=0, RCODE=0),
 *   QDCOUNT=0, ANCOUNT=1, NSCOUNT=0, ARCOUNT=0
 * - RR_NAME (34 bytes), RR_TYPE = NB (0x0020), RR_CLASS = IN (0x0001), TTL (4 bytes),
 *   RDLENGTH = 6, NB_FLAGS (2 bytes: 0x0000 unique B-node, 0x8000 group B-node), NB_ADDRESS (4 bytes).
 */
export function buildNbnsPositiveResponse(opts: {
  readonly trnId: number;
  readonly encodedName: Uint8Array;
  readonly ip: string;
  readonly group?: boolean;
  readonly ttlSeconds?: number;
}): Uint8Array {
  const ipBytes = parseIpv4Bytes(opts.ip);
  const ttl = opts.ttlSeconds ?? 300;
  const out = new Uint8Array(12 + opts.encodedName.length + 16);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, opts.trnId, false);
  dv.setUint16(2, 0x8500, false); // R=1, AA=1, RD=1
  dv.setUint16(4, 0, false); // QDCOUNT
  dv.setUint16(6, 1, false); // ANCOUNT
  dv.setUint16(8, 0, false); // NSCOUNT
  dv.setUint16(10, 0, false); // ARCOUNT
  out.set(opts.encodedName, 12);
  let p = 12 + opts.encodedName.length;
  dv.setUint16(p, NBNS_TYPE.NB, false);
  dv.setUint16(p + 2, NBNS_CLASS_IN, false);
  dv.setUint32(p + 4, ttl, false);
  dv.setUint16(p + 8, 6, false); // RDLENGTH = 2 (NB_FLAGS) + 4 (NB_ADDRESS)
  dv.setUint16(p + 10, opts.group ? 0x8000 : 0x0000, false);
  out.set(ipBytes, p + 12);
  return out;
}

/**
 * [RFC1002] Section 4.2.17 NODE STATUS REQUEST:
 * Sends a wildcard '*' (0x2A followed by 15 NULs) NBSTAT (0x0021) query to
 * discover all NetBIOS names (computer name <00>, file server <20>, workgroup)
 * registered on a peer IP.
 */
export function buildNbstatRequest(trnId: number): Uint8Array {
  const wildcard16 = new Uint8Array(16);
  wildcard16[0] = 0x2a; // '*'
  const qname = encodeNetBiosName("", 0, wildcard16);
  const out = new Uint8Array(12 + qname.length + 4);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, trnId, false);
  dv.setUint16(2, 0x0000, false); // R=0, OPCODE=0, B=0 (unicast)
  dv.setUint16(4, 1, false); // QDCOUNT = 1
  out.set(qname, 12);
  dv.setUint16(12 + qname.length, NBNS_TYPE.NBSTAT, false);
  dv.setUint16(12 + qname.length + 2, NBNS_CLASS_IN, false);
  return out;
}

export interface NodeStatusEntry {
  readonly name: string;
  readonly suffix: number;
  readonly group: boolean;
  readonly active: boolean;
}

/**
 * [RFC1002] Section 4.2.18 NODE STATUS RESPONSE:
 * Encodes the responder's local NetBIOS name table + 46-byte statistics trailer
 * (first 6 bytes = UNIT_ID / MAC address).
 */
export function buildNbstatResponse(opts: {
  readonly trnId: number;
  readonly encodedName: Uint8Array;
  readonly entries: readonly NodeStatusEntry[];
  readonly mac?: readonly number[];
}): Uint8Array {
  const statsLen = 46;
  const rdLen = 1 + opts.entries.length * 18 + statsLen;
  const out = new Uint8Array(12 + opts.encodedName.length + 10 + rdLen);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, opts.trnId, false);
  dv.setUint16(2, 0x8400, false); // R=1, AA=1
  dv.setUint16(4, 0, false);
  dv.setUint16(6, 1, false); // ANCOUNT = 1
  out.set(opts.encodedName, 12);
  let p = 12 + opts.encodedName.length;
  dv.setUint16(p, NBNS_TYPE.NBSTAT, false);
  dv.setUint16(p + 2, NBNS_CLASS_IN, false);
  dv.setUint32(p + 4, 0, false); // TTL = 0 per RFC 1002 §4.2.18
  dv.setUint16(p + 8, rdLen, false);
  p += 10;
  out[p++] = opts.entries.length & 0xff;
  for (const e of opts.entries) {
    out.fill(0x20, p, p + 15);
    const upper = e.name.toUpperCase();
    for (let i = 0; i < Math.min(15, upper.length); i++) out[p + i] = upper.charCodeAt(i) & 0xff;
    out[p + 15] = e.suffix & 0xff;
    // RFC 1002 §4.2.18 NAME_FLAGS: bit 15 = G (group), bit 10 = ACT (active, 0x0400)
    const flags = (e.group ? 0x8000 : 0) | (e.active ? 0x0400 : 0);
    dv.setUint16(p + 16, flags, false);
    p += 18;
  }
  if (opts.mac && opts.mac.length === 6) {
    for (let i = 0; i < 6; i++) out[p + i] = u8(opts.mac, i) & 0xff;
  }
  return out;
}

/** Parse an [RFC1002] §4.2.18 NODE STATUS RESPONSE into its registered NetBIOS names. */
export function parseNbstatResponse(packet: Uint8Array): {
  readonly trnId: number;
  readonly entries: readonly NodeStatusEntry[];
  readonly unitId: string;
} | null {
  if (packet.length < 12) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const trnId = dv.getUint16(0, false);
  const flags = dv.getUint16(2, false);
  if ((flags & 0x8000) === 0) return null; // not a response
  const anCount = dv.getUint16(6, false);
  if (anCount < 1) return null;
  const rrName = decodeNetBiosName(packet, 12);
  if (!rrName || rrName.nextOffset + 11 > packet.length) return null;
  let p = rrName.nextOffset;
  const rrType = dv.getUint16(p, false);
  if (rrType !== NBNS_TYPE.NBSTAT) return null;
  const rdLen = dv.getUint16(p + 8, false);
  p += 10;
  if (p + rdLen > packet.length || rdLen < 1) return null;
  const numNames = u8(packet, p++);
  if (p + numNames * 18 > packet.length) return null;
  const entries: NodeStatusEntry[] = [];
  for (let i = 0; i < numNames; i++) {
    const raw = packet.subarray(p, p + 16);
    const suffix = u8(raw, 15);
    let end = 15;
    while (end > 0 && (raw[end - 1] === 0x20 || raw[end - 1] === 0x00)) end--;
    const name = decodeOem(raw.subarray(0, end));
    const nameFlags = dv.getUint16(p + 16, false);
    entries.push({
      name,
      suffix,
      group: (nameFlags & 0x8000) !== 0,
      active: (nameFlags & 0x0400) !== 0,
    });
    p += 18;
  }
  let unitId = "00:00:00:00:00:00";
  if (p + 6 <= packet.length) {
    unitId = [...packet.subarray(p, p + 6)].map((b) => b.toString(16).padStart(2, "0")).join(":");
  }
  return { trnId, entries, unitId };
}

// ── NetBIOS Datagram Service (UDP :138, [RFC1002] §4.4) & Browser ([MS-BRWS]) ─

export const NBDGM_TYPE = {
  DIRECT_UNIQUE: 0x10,
  DIRECT_GROUP: 0x11,
  BROADCAST: 0x12,
} as const;

export const BROWSER_OPCODE = {
  HOST_ANNOUNCEMENT: 0x01,
  ANNOUNCEMENT_REQUEST: 0x02,
  REQUEST_ELECTION: 0x08,
  GET_BACKUP_LIST_REQUEST: 0x09,
  GET_BACKUP_LIST_RESPONSE: 0x0a,
  DOMAIN_ANNOUNCEMENT: 0x0c,
  LOCAL_MASTER_ANNOUNCEMENT: 0x0f,
} as const;

/** [MS-RAP] Section 2.5.5.2.1 Server Type flags used in [MS-BRWS] announcements. */
export const SV_TYPE = {
  WORKSTATION: 0x00000001,
  SERVER: 0x00000002,
  NT: 0x00001000,
  SERVER_NT: 0x00008000,
  POTENTIAL_BROWSER: 0x00010000,
  BACKUP_BROWSER: 0x00020000,
  MASTER_BROWSER: 0x00040000,
  LOCAL_LIST_ONLY: 0x40000000,
} as const;

/**
 * Wrap a mailslot payload in a minimal SMB1 SMB_COM_TRANSACTION mailslot write
 * (`\MAILSLOT\BROWSE` or `\MAILSLOT\LANMAN`) inside an [RFC1002] §4.4.2
 * NetBIOS Datagram packet.
 */
export function buildBrowserDatagram(opts: {
  readonly msgType: number;
  readonly dgmId: number;
  readonly sourceIp: string;
  readonly sourceName: string;
  readonly sourceSuffix: number;
  readonly destName: string;
  readonly destSuffix: number;
  readonly mailslot?: string;
  readonly browserFrame: Uint8Array;
}): Uint8Array {
  const mailslot = opts.mailslot ?? "\\MAILSLOT\\BROWSE";
  const mailslotBytes = concatBytes(encodeOem(mailslot), Uint8Array.from([0x00]));
  const data = opts.browserFrame;

  // SMB1 Header (32 bytes) + SMB_COM_TRANSACTION (0x25):
  // WordCount = 17 (14 fixed + 3 setup words: opcode=0x0001 Write Mailslot, priority=1, class=2)
  const smbHeaderLen = 32;
  const wordCount = 17;
  const setupLen = 6; // 3 setup words
  const byteCount = mailslotBytes.length + data.length;
  const dataOffset = smbHeaderLen + 1 + wordCount * 2 + 2 + mailslotBytes.length;

  const smb = new Uint8Array(smbHeaderLen + 1 + wordCount * 2 + 2 + byteCount);
  const sdv = new DataView(smb.buffer);
  smb.set([0xff, 0x53, 0x4d, 0x42], 0); // "\xFFSMB"
  smb[4] = 0x25; // SMB_COM_TRANSACTION
  let p = 32;
  smb[p++] = wordCount;
  sdv.setUint16(p, 0, true); // TotalParameterCount
  sdv.setUint16(p + 2, data.length, true); // TotalDataCount
  sdv.setUint16(p + 4, 0, true); // MaxParameterCount
  sdv.setUint16(p + 6, 0, true); // MaxDataCount
  smb[p + 8] = 0; // MaxSetupCount
  smb[p + 9] = 0; // Reserved
  sdv.setUint16(p + 10, 0, true); // Flags
  sdv.setUint32(p + 12, 0, true); // Timeout
  sdv.setUint16(p + 16, 0, true); // Reserved2
  sdv.setUint16(p + 18, 0, true); // ParameterCount
  sdv.setUint16(p + 20, 0, true); // ParameterOffset
  sdv.setUint16(p + 22, data.length, true); // DataCount
  sdv.setUint16(p + 24, dataOffset, true); // DataOffset
  smb[p + 26] = 3; // SetupCount
  smb[p + 27] = 0; // Reserved3
  sdv.setUint16(p + 28, 0x0001, true); // Setup[0]: TRANS_MAILSLOT_WRITE
  sdv.setUint16(p + 30, 0x0001, true); // Setup[1]: Priority
  sdv.setUint16(p + 32, 0x0002, true); // Setup[2]: Class (unreliable broadcast)
  p += 28 + setupLen;
  sdv.setUint16(p, byteCount, true);
  p += 2;
  smb.set(mailslotBytes, p);
  smb.set(data, p + mailslotBytes.length);

  // [RFC1002] §4.4.1 / §4.4.2 NetBIOS Datagram Header (14 bytes) + SOURCE_NAME + DEST_NAME + USER_DATA
  const srcNb = encodeNetBiosName(opts.sourceName, opts.sourceSuffix);
  const dstNb = encodeNetBiosName(opts.destName, opts.destSuffix);
  const dgmLength = srcNb.length + dstNb.length + smb.length;
  const out = new Uint8Array(14 + dgmLength);
  const dv = new DataView(out.buffer);
  out[0] = opts.msgType & 0xff;
  // FLAGS: SNT=00 (B-node), F=1 (bit 1 = 0x02), M=0
  out[1] = 0x02;
  dv.setUint16(2, opts.dgmId & 0xffff, false);
  out.set(parseIpv4Bytes(opts.sourceIp), 4);
  dv.setUint16(8, 138, false); // SOURCE_PORT
  dv.setUint16(10, dgmLength, false); // DGM_LENGTH
  dv.setUint16(12, 0, false); // PACKET_OFFSET
  out.set(srcNb, 14);
  out.set(dstNb, 14 + srcNb.length);
  out.set(smb, 14 + srcNb.length + dstNb.length);
  return out;
}

/**
 * [MS-BRWS] Section 2.2.1 HostAnnouncement (opcode 0x01) and
 * Section 2.2.10 LocalMasterAnnouncement (opcode 0x0F).
 *
 * "0x01/0x0F (1 byte) | UpdateCount (1 byte = 0x00) | Periodicity (4 bytes, ms) |
 *  ServerName (16 bytes, NUL-terminated ASCII) | OSVersionMajor (1) | OSVersionMinor (1) |
 *  ServerType (4) | BrowserVersionMajor (1 = 0x0F) | BrowserVersionMinor (1 = 0x01) |
 *  Signature (2 = 0xAA55) | Comment (NUL-terminated ASCII <= 43 bytes)"
 */
export function buildHostAnnouncementFrame(opts: {
  readonly opcode?: 0x01 | 0x0f;
  readonly periodicityMs: number;
  readonly serverName: string;
  readonly osMajor?: number;
  readonly osMinor?: number;
  readonly serverType: number;
  readonly comment?: string;
}): Uint8Array {
  const commentBytes = encodeOem((opts.comment ?? "").slice(0, 42));
  const out = new Uint8Array(32 + commentBytes.length + 1);
  const dv = new DataView(out.buffer);
  out[0] = opts.opcode ?? BROWSER_OPCODE.HOST_ANNOUNCEMENT;
  out[1] = 0x00; // UpdateCount: "MUST be sent as 0x00 and MUST be ignored on receipt."
  dv.setUint32(2, opts.periodicityMs >>> 0, true);
  const nameBytes = encodeOem(toNetBiosName(opts.serverName));
  out.set(nameBytes.subarray(0, 15), 6); // byte 21 stays 0x00 NUL terminator
  out[22] = opts.osMajor ?? 5; // Windows 2000/XP era informational version
  out[23] = opts.osMinor ?? 1;
  dv.setUint32(24, opts.serverType >>> 0, true);
  out[28] = 0x0f; // BrowserVersionMajor: "Announcing servers MUST set this to 0x0F."
  out[29] = 0x01; // BrowserVersionMinor: "Announcing servers MUST set this to 0x01."
  dv.setUint16(30, 0xaa55, true); // Signature: "MUST be set to 0xAA55."
  out.set(commentBytes, 32);
  out[32 + commentBytes.length] = 0x00;
  return out;
}

/**
 * [MS-BRWS] Section 2.2.5 GetBackupListResponse Browser Frame:
 * "0x0A (1 byte) | BackupServerCount (1 byte) | Token (4 bytes) |
 *  BackupServerList (series of NUL-terminated ASCII strings, each <= 16 bytes)"
 */
export function buildGetBackupListResponseFrame(
  token: number,
  backupServers: readonly string[],
): Uint8Array {
  const names = backupServers.map((s) =>
    concatBytes(encodeOem(toNetBiosName(s)), Uint8Array.from([0])),
  );
  const totalNames = names.reduce((acc, b) => acc + b.length, 0);
  const out = new Uint8Array(6 + totalNames);
  const dv = new DataView(out.buffer);
  out[0] = BROWSER_OPCODE.GET_BACKUP_LIST_RESPONSE;
  out[1] = names.length & 0xff;
  dv.setUint32(2, token >>> 0, true);
  let p = 6;
  for (const b of names) {
    out.set(b, p);
    p += b.length;
  }
  return out;
}

export type ParsedBrowserFrame =
  | {
      readonly kind: "host-announcement";
      readonly opcode: number;
      readonly serverName: string;
      readonly serverType: number;
      readonly osMajor: number;
      readonly osMinor: number;
      readonly comment: string;
    }
  | {
      readonly kind: "announcement-request";
    }
  | {
      readonly kind: "get-backup-list-request";
      readonly requestedCount: number;
      readonly token: number;
    };

export interface ParsedBrowserDatagram {
  readonly sourceIp: string;
  readonly sourceName: DecodedNetBiosName;
  readonly destName: DecodedNetBiosName;
  readonly mailslot: string;
  readonly frame: ParsedBrowserFrame;
}

/** Parse an incoming UDP :138 NetBIOS Datagram carrying an SMB1 `\MAILSLOT\BROWSE` frame. */
export function parseBrowserDatagram(packet: Uint8Array): ParsedBrowserDatagram | null {
  if (packet.length < 14) return null;
  const msgType = u8(packet, 0);
  if (
    msgType !== NBDGM_TYPE.DIRECT_UNIQUE &&
    msgType !== NBDGM_TYPE.DIRECT_GROUP &&
    msgType !== NBDGM_TYPE.BROADCAST
  ) {
    return null;
  }
  const sourceIp = `${String(packet[4])}.${String(packet[5])}.${String(packet[6])}.${String(packet[7])}`;
  const sourceName = decodeNetBiosName(packet, 14);
  if (!sourceName) return null;
  const destName = decodeNetBiosName(packet, sourceName.nextOffset);
  if (!destName) return null;

  const smbOff = destName.nextOffset;
  if (smbOff + 35 > packet.length) return null;
  if (
    packet[smbOff] !== 0xff ||
    packet[smbOff + 1] !== 0x53 ||
    packet[smbOff + 2] !== 0x4d ||
    packet[smbOff + 3] !== 0x42 ||
    packet[smbOff + 4] !== 0x25 // SMB_COM_TRANSACTION
  ) {
    return null;
  }
  const smb = packet.subarray(smbOff);
  const sdv = new DataView(smb.buffer, smb.byteOffset, smb.byteLength);
  const wordCount = u8(smb, 32);
  if (wordCount < 14 || 33 + wordCount * 2 + 2 > smb.length) return null;
  const dataCount = sdv.getUint16(33 + 22, true);
  const dataOffset = sdv.getUint16(33 + 24, true);
  const byteCountOff = 33 + wordCount * 2;
  const byteCount = sdv.getUint16(byteCountOff, true);
  const nameStart = byteCountOff + 2;
  if (nameStart + byteCount > smb.length || dataOffset + dataCount > smb.length || dataCount < 1) {
    return null;
  }
  let nul = nameStart;
  while (nul < smb.length && smb[nul] !== 0) nul++;
  const mailslot = decodeOem(smb.subarray(nameStart, nul)).toUpperCase();
  if (!mailslot.startsWith("\\MAILSLOT\\")) return null;

  const data = smb.subarray(dataOffset, dataOffset + dataCount);
  const ddv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const opcode = u8(data, 0);

  if (
    (opcode === BROWSER_OPCODE.HOST_ANNOUNCEMENT ||
      opcode === BROWSER_OPCODE.LOCAL_MASTER_ANNOUNCEMENT ||
      opcode === BROWSER_OPCODE.DOMAIN_ANNOUNCEMENT) &&
    data.length >= 32
  ) {
    let nameEnd = 6;
    while (nameEnd < 22 && data[nameEnd] !== 0) nameEnd++;
    const serverName = decodeOem(data.subarray(6, nameEnd)).trim();
    const osMajor = u8(data, 22);
    const osMinor = u8(data, 23);
    const serverType = ddv.getUint32(24, true);
    let commentEnd = 32;
    while (commentEnd < data.length && data[commentEnd] !== 0) commentEnd++;
    const comment = decodeOem(data.subarray(32, commentEnd));
    return {
      sourceIp,
      sourceName,
      destName,
      mailslot,
      frame: {
        kind: "host-announcement",
        opcode,
        serverName,
        serverType,
        osMajor,
        osMinor,
        comment,
      },
    };
  }

  if (opcode === BROWSER_OPCODE.ANNOUNCEMENT_REQUEST) {
    return { sourceIp, sourceName, destName, mailslot, frame: { kind: "announcement-request" } };
  }

  if (opcode === BROWSER_OPCODE.GET_BACKUP_LIST_REQUEST && data.length >= 6) {
    return {
      sourceIp,
      sourceName,
      destName,
      mailslot,
      frame: {
        kind: "get-backup-list-request",
        requestedCount: u8(data, 1),
        token: ddv.getUint32(2, true),
      },
    };
  }

  return null;
}
