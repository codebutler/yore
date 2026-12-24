// SPNEGO ([RFC4178] / [MS-SPNG]) and NTLMSSP ([MS-NLMP]) token codec and
// handshake helpers for both SMB server and SMB client roles.
//
// All wire layouts and steps quote [MS-NLMP], [MS-SPNG], and [RFC4178] verbatim.

import {
  concatBytes,
  constantTimeEqual,
  decodeOem,
  decodeUtf16Le,
  encodeOem,
  encodeUtf16Le,
} from "./types.ts";
import { computeNtlmv2Response, hmacMd5, md4, md5, rc4 } from "./crypto.ts";

// ── ASN.1 / DER & SPNEGO ([RFC4178] §4, [MS-SPNG] §2.2.1) ──────────────────

/**
 * [RFC4178] Section 4.2:
 * "The SPNEGO pseudo mechanism is identified by the Object Identifier
 * iso.org.dod.internet.security.mechanism.snego (1.3.6.1.5.5.2)."
 * DER content bytes (without 0x06 tag/length): 2b 06 01 05 05 02.
 */
export const OID_SPNEGO = Uint8Array.from([0x2b, 0x06, 0x01, 0x05, 0x05, 0x02]);

/**
 * [MS-NLMP] / [MS-SPNG]: NTLMSSP mechanism OID 1.3.6.1.4.1.311.2.2.10.
 * DER content bytes: 2b 06 01 04 01 82 37 02 02 0a.
 */
export const OID_NTLMSSP = Uint8Array.from([
  0x2b, 0x06, 0x01, 0x04, 0x01, 0x82, 0x37, 0x02, 0x02, 0x0a,
]);

function derLen(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.from([n]);
  if (n < 0x100) return Uint8Array.from([0x81, n]);
  return Uint8Array.from([0x82, (n >> 8) & 0xff, n & 0xff]);
}

function derTlv(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.from([tag]), derLen(content.length), content);
}

interface DerNode {
  readonly tag: number;
  readonly content: Uint8Array;
  readonly next: number;
}

function readDer(bytes: Uint8Array, offset: number): DerNode | null {
  if (offset >= bytes.length) return null;
  const tag = bytes[offset] ?? 0;
  let pos = offset + 1;
  if (pos >= bytes.length) return null;
  const firstLen = bytes[pos++] ?? 0;
  let len: number;
  if ((firstLen & 0x80) === 0) {
    len = firstLen;
  } else {
    const count = firstLen & 0x7f;
    if (count === 0 || count > 4 || pos + count > bytes.length) return null;
    len = 0;
    for (let i = 0; i < count; i++) len = len * 256 + (bytes[pos++] ?? 0);
  }
  if (pos + len > bytes.length) return null;
  return { tag, content: bytes.subarray(pos, pos + len), next: pos + len };
}

function readChildren(content: Uint8Array): DerNode[] {
  const out: DerNode[] = [];
  let pos = 0;
  while (pos < content.length) {
    const node = readDer(content, pos);
    if (!node) break;
    out.push(node);
    pos = node.next;
  }
  return out;
}

/**
 * [MS-SPNG] Section 3.2.5.2 NegTokenInit2 Variation for Server-Initiation:
 * "The server generates a NegTokenInit2 message that includes the OIDs of the
 * security protocols that the server supports... The hintAddress field MUST be
 * omitted and not transmitted."
 *
 * Sent in SMB2 NEGOTIATE Response SecurityBuffer so Windows/Linux clients
 * immediately know this server speaks NTLMSSP.
 */
export function encodeSpnegoServerInit(mechs: readonly Uint8Array[] = [OID_NTLMSSP]): Uint8Array {
  const mechList = derTlv(0x30, concatBytes(...mechs.map((oid) => derTlv(0x06, oid))));
  // NegTokenInit ::= SEQUENCE { mechTypes [0] MechTypeList, ... }
  const negTokenInit = derTlv(0x30, derTlv(0xa0, mechList));
  // NegotiationToken ::= CHOICE { negTokenInit [0] NegTokenInit, ... }
  const choice = derTlv(0xa0, negTokenInit);
  // GSS-API InitialContextToken ([RFC2743] §3.1): [APPLICATION 0] { OID_SPNEGO, choice }
  return derTlv(0x60, concatBytes(derTlv(0x06, OID_SPNEGO), choice));
}

/**
 * [RFC4178] Section 4.2.1 negTokenInit:
 *
 *   NegTokenInit ::= SEQUENCE {
 *       mechTypes       [0] MechTypeList,
 *       reqFlags        [1] ContextFlags  OPTIONAL,
 *       mechToken       [2] OCTET STRING  OPTIONAL,
 *       mechListMIC     [3] OCTET STRING  OPTIONAL,
 *       ...
 *   }
 */
export function encodeSpnegoNegTokenInit(
  mechToken: Uint8Array,
  mechs: readonly Uint8Array[] = [OID_NTLMSSP],
): Uint8Array {
  const mechList = derTlv(0x30, concatBytes(...mechs.map((oid) => derTlv(0x06, oid))));
  const negTokenInit = derTlv(
    0x30,
    concatBytes(derTlv(0xa0, mechList), derTlv(0xa2, derTlv(0x04, mechToken))),
  );
  return derTlv(0x60, concatBytes(derTlv(0x06, OID_SPNEGO), derTlv(0xa0, negTokenInit)));
}

/**
 * [RFC4178] Section 4.2.2 negTokenResp:
 *
 *   NegTokenResp ::= SEQUENCE {
 *       negState       [0] ENUMERATED {
 *           accept-completed    (0),
 *           accept-incomplete   (1),
 *           reject              (2),
 *           request-mic         (3)
 *       }                                 OPTIONAL,
 *       supportedMech   [1] MechType      OPTIONAL,
 *       responseToken   [2] OCTET STRING  OPTIONAL,
 *       mechListMIC     [3] OCTET STRING  OPTIONAL,
 *       ...
 *   }
 */
export const SPNEGO_STATE = {
  ACCEPT_COMPLETED: 0,
  ACCEPT_INCOMPLETE: 1,
  REJECT: 2,
  REQUEST_MIC: 3,
} as const;

export function encodeSpnegoNegTokenResp(opts: {
  readonly negState?: number;
  readonly supportedMech?: Uint8Array;
  readonly responseToken?: Uint8Array;
  readonly mechListMic?: Uint8Array;
}): Uint8Array {
  const fields: Uint8Array[] = [];
  if (opts.negState !== undefined) {
    fields.push(derTlv(0xa0, derTlv(0x0a, Uint8Array.from([opts.negState]))));
  }
  if (opts.supportedMech) {
    fields.push(derTlv(0xa1, derTlv(0x06, opts.supportedMech)));
  }
  if (opts.responseToken) {
    fields.push(derTlv(0xa2, derTlv(0x04, opts.responseToken)));
  }
  if (opts.mechListMic) {
    fields.push(derTlv(0xa3, derTlv(0x04, opts.mechListMic)));
  }
  // NegotiationToken ::= CHOICE { negTokenResp [1] NegTokenResp }
  return derTlv(0xa1, derTlv(0x30, concatBytes(...fields)));
}

/**
 * Extract an embedded NTLMSSP token from either a raw NTLMSSP buffer or a SPNEGO
 * NegTokenInit / NegTokenResp wrapper. Returns null if no NTLMSSP payload is present.
 */
export function unwrapSpnegoOrRawNtlm(token: Uint8Array): {
  readonly wrappedInSpnego: boolean;
  readonly ntlm: Uint8Array | null;
  readonly negState?: number;
  /** The mechanisms the first message offers, as they were written. */
  readonly mechList?: Uint8Array;
  /** What proves that nobody changed that list on the way. */
  readonly mechListMic?: Uint8Array;
} {
  if (isNtlmSignature(token)) {
    return { wrappedInSpnego: false, ntlm: token };
  }
  const outer = readDer(token, 0);
  if (!outer) return { wrappedInSpnego: false, ntlm: null };

  // GSS-API InitialContextToken (0x60) -> OID_SPNEGO + [0] NegTokenInit
  if (outer.tag === 0x60) {
    const innerNodes = readChildren(outer.content);
    const choice = innerNodes.find((n) => n.tag === 0xa0);
    if (!choice) return { wrappedInSpnego: true, ntlm: null };
    const seq = readDer(choice.content, 0);
    if (!seq || seq.tag !== 0x30) return { wrappedInSpnego: true, ntlm: null };
    const fields = readChildren(seq.content);
    const mechList = fields.find((n) => n.tag === 0xa0)?.content;
    const mechTokenWrapper = fields.find((n) => n.tag === 0xa2);
    if (!mechTokenWrapper) return { wrappedInSpnego: true, ntlm: null, mechList };
    const octets = readDer(mechTokenWrapper.content, 0);
    if (!octets || octets.tag !== 0x04) return { wrappedInSpnego: true, ntlm: null, mechList };
    return {
      wrappedInSpnego: true,
      ntlm: isNtlmSignature(octets.content) ? octets.content : null,
      mechList,
    };
  }

  // Subsequent SPNEGO NegTokenResp ([1] = 0xa1 -> SEQUENCE)
  if (outer.tag === 0xa1) {
    const seq = readDer(outer.content, 0);
    if (!seq || seq.tag !== 0x30) return { wrappedInSpnego: true, ntlm: null };
    const fields = readChildren(seq.content);
    let negState: number | undefined;
    const stateNode = fields.find((n) => n.tag === 0xa0);
    if (stateNode) {
      const enumNode = readDer(stateNode.content, 0);
      if (enumNode && enumNode.tag === 0x0a && enumNode.content.length >= 1) {
        negState = enumNode.content[0];
      }
    }
    const micWrapper = fields.find((n) => n.tag === 0xa3);
    const mechListMic = micWrapper && readDer(micWrapper.content, 0)?.content;
    const respTokenWrapper = fields.find((n) => n.tag === 0xa2);
    if (!respTokenWrapper) return { wrappedInSpnego: true, ntlm: null, negState, mechListMic };
    const octets = readDer(respTokenWrapper.content, 0);
    if (!octets || octets.tag !== 0x04) return { wrappedInSpnego: true, ntlm: null, negState };
    return {
      wrappedInSpnego: true,
      ntlm: isNtlmSignature(octets.content) ? octets.content : null,
      negState,
      mechListMic,
    };
  }

  return { wrappedInSpnego: false, ntlm: null };
}

// ── NTLMSSP ([MS-NLMP] §2.2.1 & §2.2.2) ───────────────────────────────────

/**
 * [MS-NLMP] Section 2.2.1.1 / 2.2.1.2 / 2.2.1.3:
 * "Signature (8 bytes): An 8-byte character array that MUST contain the ASCII
 * string ('N', 'T', 'L', 'M', 'S', 'S', 'P', '\0')."
 */
export const NTLMSSP_SIG = Uint8Array.from([0x4e, 0x54, 0x4c, 0x4d, 0x53, 0x53, 0x50, 0x00]);

export function isNtlmSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== NTLMSSP_SIG[i]) return false;
  return true;
}

/**
 * [MS-NLMP] Section 2.2.2.5 NEGOTIATE flags.
 */
export const NTLM_FLAG = {
  /** A: "If set, requests Unicode character set encoding." */
  NEGOTIATE_UNICODE: 0x00000001,
  /** B: "If set, requests OEM character set encoding." */
  NEGOTIATE_OEM: 0x00000002,
  /** C: "If set, a TargetName field of the CHALLENGE_MESSAGE (section 2.2.1.2) MUST be supplied." */
  REQUEST_TARGET: 0x00000004,
  /** D: "If set, requests session key negotiation for message signatures." */
  NEGOTIATE_SIGN: 0x00000010,
  /** E: "If set, requests session key negotiation for message confidentiality." */
  NEGOTIATE_SEAL: 0x00000020,
  /** G: "If set, requests LAN Manager (LM) session key computation." */
  NEGOTIATE_LM_KEY: 0x00000080,
  /** H: "If set, requests usage of the NTLM v1 session security protocol." */
  NEGOTIATE_NTLM: 0x00000200,
  /** J: "If set, the connection SHOULD be anonymous." */
  ANONYMOUS: 0x00000800,
  /** K: "If set, the domain name is provided (section 2.2.1.1)." */
  NEGOTIATE_OEM_DOMAIN_SUPPLIED: 0x00001000,
  /** L: "This flag indicates whether the Workstation field is present." */
  NEGOTIATE_OEM_WORKSTATION_SUPPLIED: 0x00002000,
  /** M: "If set, a session key is generated regardless of the states of NTLMSSP_NEGOTIATE_SIGN and NTLMSSP_NEGOTIATE_SEAL." */
  NEGOTIATE_ALWAYS_SIGN: 0x00008000,
  /** N: "If set, TargetName MUST be a domain name." */
  TARGET_TYPE_DOMAIN: 0x00010000,
  /** O: "If set, TargetName MUST be a server name." */
  TARGET_TYPE_SERVER: 0x00020000,
  /** P: "If set, requests usage of the NTLM v2 session security." */
  NEGOTIATE_EXTENDED_SESSIONSECURITY: 0x00080000,
  /** S: "If set, indicates that the TargetInfo fields in the CHALLENGE_MESSAGE (section 2.2.1.2) are populated." */
  NEGOTIATE_TARGET_INFO: 0x00800000,
  /** T: "If set, requests the protocol version number." */
  NEGOTIATE_VERSION: 0x02000000,
  /** U: "If set, requests 128-bit session key negotiation." */
  NEGOTIATE_128: 0x20000000,
  /** V: "If set, requests an explicit key exchange." */
  NEGOTIATE_KEY_EXCH: 0x40000000,
  /** W: "If set, requests 56-bit encryption." */
  NEGOTIATE_56: 0x80000000,
} as const;

/**
 * [MS-NLMP] Section 2.2.2.1 AV_PAIR AvId values.
 */
export const AV_ID = {
  /** "Indicates that this is the last AV_PAIR in the list. AvLen MUST be 0." */
  EOL: 0x0000,
  /** "The server's NetBIOS computer name. The name MUST be in Unicode, and is not null-terminated." */
  NB_COMPUTER_NAME: 0x0001,
  /** "The server's NetBIOS domain name. The name MUST be in Unicode, and is not null-terminated." */
  NB_DOMAIN_NAME: 0x0002,
  /** "The fully qualified domain name (FQDN) of the computer." */
  DNS_COMPUTER_NAME: 0x0003,
  /** "The FQDN of the domain." */
  DNS_DOMAIN_NAME: 0x0004,
  /** "A 32-bit value indicating server or client configuration." */
  FLAGS: 0x0006,
  /** "A FILETIME structure ([MS-DTYP] section 2.3.3) in little-endian byte order that contains the server local time." */
  TIMESTAMP: 0x0007,
} as const;

export interface AvPair {
  readonly id: number;
  readonly value: Uint8Array;
}

/**
 * Encode a sequence of [MS-NLMP] §2.2.2.1 AV_PAIR structures, terminated by
 * MsvAvEOL ("When AV pairs are specified, MsvAvEOL MUST be the last item specified.").
 */
export function encodeAvPairs(pairs: readonly AvPair[]): Uint8Array {
  let total = 4; // MsvAvEOL (id=0, len=0)
  for (const p of pairs) {
    if (p.id === AV_ID.EOL) continue;
    total += 4 + p.value.length;
  }
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  let pos = 0;
  for (const p of pairs) {
    if (p.id === AV_ID.EOL) continue;
    dv.setUint16(pos, p.id, true);
    dv.setUint16(pos + 2, p.value.length, true);
    out.set(p.value, pos + 4);
    pos += 4 + p.value.length;
  }
  // MsvAvEOL: AvId=0x0000, AvLen=0x0000
  dv.setUint16(pos, AV_ID.EOL, true);
  dv.setUint16(pos + 2, 0, true);
  return out;
}

/** Decode a [MS-NLMP] §2.2.2.1 AV_PAIR list from TargetInfo bytes. */
export function decodeAvPairs(bytes: Uint8Array): AvPair[] {
  const out: AvPair[] = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  while (pos + 4 <= bytes.length) {
    const id = dv.getUint16(pos, true);
    const len = dv.getUint16(pos + 2, true);
    pos += 4;
    if (id === AV_ID.EOL) break;
    if (pos + len > bytes.length) break;
    out.push({ id, value: bytes.subarray(pos, pos + len) });
    pos += len;
  }
  return out;
}

function readSecBuf(msg: Uint8Array, fieldOffset: number): Uint8Array {
  if (fieldOffset + 8 > msg.length) return new Uint8Array(0);
  const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  const len = dv.getUint16(fieldOffset, true);
  const off = dv.getUint32(fieldOffset + 4, true);
  if (len === 0 || off + len > msg.length) return new Uint8Array(0);
  return msg.subarray(off, off + len);
}

export interface ParsedNtlmNegotiate {
  readonly type: 1;
  readonly flags: number;
}

export interface ParsedNtlmChallenge {
  readonly type: 2;
  readonly flags: number;
  readonly serverChallenge: Uint8Array;
  readonly targetName: string;
  readonly targetInfoBytes: Uint8Array;
  readonly targetInfo: readonly AvPair[];
}

export interface ParsedNtlmAuthenticate {
  readonly type: 3;
  readonly flags: number;
  readonly domain: string;
  readonly user: string;
  readonly workstation: string;
  readonly lmResponse: Uint8Array;
  readonly ntResponse: Uint8Array;
  readonly encryptedRandomSessionKey: Uint8Array;
  readonly isAnonymous: boolean;
}

export type ParsedNtlmMessage = ParsedNtlmNegotiate | ParsedNtlmChallenge | ParsedNtlmAuthenticate;

/** Parse an NTLMSSP Type 1, Type 2, or Type 3 message ([MS-NLMP] §2.2.1). */
export function parseNtlmMessage(msg: Uint8Array): ParsedNtlmMessage | null {
  if (!isNtlmSignature(msg)) return null;
  const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  const messageType = dv.getUint32(8, true);

  if (messageType === 1) {
    if (msg.length < 16) return null;
    return { type: 1, flags: dv.getUint32(12, true) };
  }

  if (messageType === 2) {
    if (msg.length < 32) return null;
    const flags = dv.getUint32(20, true);
    const unicode = (flags & NTLM_FLAG.NEGOTIATE_UNICODE) !== 0;
    const targetNameBytes = readSecBuf(msg, 12);
    const targetName = unicode ? decodeUtf16Le(targetNameBytes) : decodeOem(targetNameBytes);
    const serverChallenge = msg.slice(24, 32);
    const targetInfoBytes =
      (flags & NTLM_FLAG.NEGOTIATE_TARGET_INFO) !== 0 && msg.length >= 48
        ? readSecBuf(msg, 40)
        : new Uint8Array(0);
    return {
      type: 2,
      flags,
      serverChallenge,
      targetName,
      targetInfoBytes,
      targetInfo: decodeAvPairs(targetInfoBytes),
    };
  }

  if (messageType === 3) {
    if (msg.length < 64) return null;
    const flags = dv.getUint32(60, true);
    const unicode = (flags & NTLM_FLAG.NEGOTIATE_UNICODE) !== 0;
    const decodeText = (b: Uint8Array) => (unicode ? decodeUtf16Le(b) : decodeOem(b));
    const lmResponse = readSecBuf(msg, 12);
    const ntResponse = readSecBuf(msg, 20);
    const domain = decodeText(readSecBuf(msg, 28));
    const user = decodeText(readSecBuf(msg, 36));
    const workstation = decodeText(readSecBuf(msg, 44));
    const encryptedRandomSessionKey = readSecBuf(msg, 52);
    const isAnonymous =
      (flags & NTLM_FLAG.ANONYMOUS) !== 0 ||
      (user === "" && ntResponse.length === 0 && lmResponse.length <= 1);
    return {
      type: 3,
      flags,
      domain,
      user,
      workstation,
      lmResponse,
      ntResponse,
      encryptedRandomSessionKey,
      isAnonymous,
    };
  }

  return null;
}

/**
 * Build a [MS-NLMP] §2.2.1.1 NEGOTIATE_MESSAGE (Type 1) for the SMB client.
 */
export function buildNtlmNegotiate(
  flags: number = NTLM_FLAG.NEGOTIATE_UNICODE |
    NTLM_FLAG.REQUEST_TARGET |
    NTLM_FLAG.NEGOTIATE_NTLM |
    NTLM_FLAG.NEGOTIATE_ALWAYS_SIGN |
    NTLM_FLAG.NEGOTIATE_EXTENDED_SESSIONSECURITY |
    NTLM_FLAG.NEGOTIATE_128 |
    NTLM_FLAG.NEGOTIATE_56 |
    NTLM_FLAG.NEGOTIATE_KEY_EXCH |
    NTLM_FLAG.NEGOTIATE_TARGET_INFO,
): Uint8Array {
  const out = new Uint8Array(32);
  out.set(NTLMSSP_SIG, 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, 1, true); // MessageType = 0x00000001
  dv.setUint32(12, flags >>> 0, true);
  // DomainNameFields (16..23) = 0, WorkstationFields (24..31) = 0
  return out;
}

/**
 * Build a [MS-NLMP] §2.2.1.2 CHALLENGE_MESSAGE (Type 2) for the SMB server.
 */
export function buildNtlmChallenge(opts: {
  readonly serverName: string;
  readonly domainName: string;
  readonly serverChallenge: Uint8Array;
  readonly clientFlags: number;
  readonly timestamp: bigint;
  /** The client may choose the session's key, which it needs only when it says
   *  who it is. */
  readonly keyExchange?: boolean;
}): Uint8Array {
  // [MS-NLMP] §2.2.2.5:
  // "A==1: The choice of character set encoding MUST be Unicode.
  //  A==0 and B==1: The choice of character set encoding MUST be OEM."
  const useUnicode = (opts.clientFlags & NTLM_FLAG.NEGOTIATE_UNICODE) !== 0;
  let flags =
    (useUnicode ? NTLM_FLAG.NEGOTIATE_UNICODE : NTLM_FLAG.NEGOTIATE_OEM) |
    NTLM_FLAG.REQUEST_TARGET |
    NTLM_FLAG.NEGOTIATE_NTLM |
    NTLM_FLAG.TARGET_TYPE_SERVER |
    NTLM_FLAG.NEGOTIATE_TARGET_INFO |
    NTLM_FLAG.NEGOTIATE_ALWAYS_SIGN;
  if ((opts.clientFlags & NTLM_FLAG.NEGOTIATE_EXTENDED_SESSIONSECURITY) !== 0) {
    flags |= NTLM_FLAG.NEGOTIATE_EXTENDED_SESSIONSECURITY;
  }
  if ((opts.clientFlags & NTLM_FLAG.NEGOTIATE_SIGN) !== 0) {
    flags |= NTLM_FLAG.NEGOTIATE_SIGN;
  }
  // SMB seals its messages itself; who wants that asks for it here, too, and
  // leaves when it is not granted.
  flags |= opts.clientFlags & NTLM_FLAG.NEGOTIATE_SEAL;
  if ((opts.clientFlags & NTLM_FLAG.NEGOTIATE_128) !== 0) {
    flags |= NTLM_FLAG.NEGOTIATE_128;
  }
  if ((opts.clientFlags & NTLM_FLAG.NEGOTIATE_56) !== 0) {
    flags |= NTLM_FLAG.NEGOTIATE_56;
  }
  if (opts.keyExchange) flags |= opts.clientFlags & NTLM_FLAG.NEGOTIATE_KEY_EXCH;

  const targetNameBytes = useUnicode ? encodeUtf16Le(opts.serverName) : encodeOem(opts.serverName);

  const tsBytes = new Uint8Array(8);
  new DataView(tsBytes.buffer).setBigUint64(0, opts.timestamp, true);

  // [MS-NLMP] §2.2.1.2:
  // "Note If a TargetInfo AV_PAIR Value is textual, it MUST be encoded in
  // Unicode irrespective of what character set was negotiated (section 2.2.2.1)."
  const targetInfoBytes = encodeAvPairs([
    { id: AV_ID.NB_DOMAIN_NAME, value: encodeUtf16Le(opts.domainName) },
    { id: AV_ID.NB_COMPUTER_NAME, value: encodeUtf16Le(opts.serverName) },
    { id: AV_ID.DNS_DOMAIN_NAME, value: encodeUtf16Le(opts.domainName) },
    { id: AV_ID.DNS_COMPUTER_NAME, value: encodeUtf16Le(opts.serverName) },
    { id: AV_ID.TIMESTAMP, value: tsBytes },
  ]);

  // Fixed header is 56 bytes (includes 8-byte zeroed Version field).
  const targetNameOff = 56;
  const targetInfoOff = targetNameOff + targetNameBytes.length;
  const out = new Uint8Array(targetInfoOff + targetInfoBytes.length);
  out.set(NTLMSSP_SIG, 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, 2, true); // MessageType = 0x00000002
  dv.setUint16(12, targetNameBytes.length, true);
  dv.setUint16(14, targetNameBytes.length, true);
  dv.setUint32(16, targetNameOff, true);
  dv.setUint32(20, flags >>> 0, true);
  out.set(opts.serverChallenge.subarray(0, 8), 24);
  // Reserved (32..39) = 0
  dv.setUint16(40, targetInfoBytes.length, true);
  dv.setUint16(42, targetInfoBytes.length, true);
  dv.setUint32(44, targetInfoOff, true);
  // Version (48..55) = 0
  out.set(targetNameBytes, targetNameOff);
  out.set(targetInfoBytes, targetInfoOff);
  return out;
}

/**
 * Build a [MS-NLMP] §2.2.1.3 AUTHENTICATE_MESSAGE (Type 3) for the SMB client,
 * returning both the wire token and the exported session key (for SMB2/3 signing).
 */
export function buildNtlmAuthenticate(opts: {
  readonly challenge: ParsedNtlmChallenge;
  readonly user: string;
  readonly password: string;
  readonly domain: string;
  readonly workstation: string;
  readonly clientChallenge: Uint8Array;
  readonly randomSessionKey: Uint8Array;
  readonly time: bigint;
}): { readonly message: Uint8Array; readonly exportedSessionKey: Uint8Array } {
  const isAnon = opts.user === "" && opts.password === "";
  const useUnicode = (opts.challenge.flags & NTLM_FLAG.NEGOTIATE_UNICODE) !== 0;
  const encodeText = (s: string) => (useUnicode ? encodeUtf16Le(s) : encodeOem(s));

  // Prefer server's MsvAvTimestamp when present ([MS-NLMP] §3.1.5.1.2).
  let time = opts.time;
  const tsPair = opts.challenge.targetInfo.find((p) => p.id === AV_ID.TIMESTAMP);
  if (tsPair && tsPair.value.length === 8) {
    time = new DataView(tsPair.value.buffer, tsPair.value.byteOffset, 8).getBigUint64(0, true);
  }

  const serverName =
    opts.challenge.targetInfoBytes.length > 0
      ? opts.challenge.targetInfoBytes
      : encodeAvPairs([
          { id: AV_ID.NB_COMPUTER_NAME, value: encodeUtf16Le(opts.challenge.targetName) },
        ]);

  const { ntChallengeResponse, lmChallengeResponse, sessionBaseKey } = computeNtlmv2Response({
    user: opts.user,
    password: opts.password,
    userDomain: opts.domain,
    serverChallenge: opts.challenge.serverChallenge,
    clientChallenge: opts.clientChallenge,
    time,
    serverName,
  });

  // [MS-NLMP] §3.1.5.1.2:
  // If NTLMSSP_NEGOTIATE_KEY_EXCH is negotiated (and not anonymous),
  // ExportedSessionKey = RandomSessionKey and EncryptedRandomSessionKey = RC4K(KeyExchangeKey, ExportedSessionKey).
  // For NTLMv2, KeyExchangeKey == SessionBaseKey ([MS-NLMP] §3.4.5.1).
  const doKeyExch = !isAnon && (opts.challenge.flags & NTLM_FLAG.NEGOTIATE_KEY_EXCH) !== 0;
  const exportedSessionKey = isAnon
    ? new Uint8Array(16)
    : doKeyExch
      ? opts.randomSessionKey.slice(0, 16)
      : sessionBaseKey;
  const encryptedRandomSessionKey = doKeyExch
    ? rc4(sessionBaseKey, exportedSessionKey)
    : new Uint8Array(0);

  let flags =
    (useUnicode ? NTLM_FLAG.NEGOTIATE_UNICODE : NTLM_FLAG.NEGOTIATE_OEM) |
    NTLM_FLAG.NEGOTIATE_NTLM |
    NTLM_FLAG.NEGOTIATE_EXTENDED_SESSIONSECURITY |
    NTLM_FLAG.NEGOTIATE_ALWAYS_SIGN |
    NTLM_FLAG.NEGOTIATE_128 |
    NTLM_FLAG.NEGOTIATE_56;
  if (isAnon) flags |= NTLM_FLAG.ANONYMOUS;
  if (doKeyExch) flags |= NTLM_FLAG.NEGOTIATE_KEY_EXCH;
  if ((opts.challenge.flags & NTLM_FLAG.NEGOTIATE_SIGN) !== 0 && !isAnon) {
    flags |= NTLM_FLAG.NEGOTIATE_SIGN;
  }

  const domainBytes = encodeText(opts.domain);
  const userBytes = encodeText(opts.user);
  const wsBytes = encodeText(opts.workstation);

  // Fixed header without Version/MIC = 64 bytes.
  const headerLen = 64;
  const lmOff = headerLen;
  const ntOff = lmOff + lmChallengeResponse.length;
  const domOff = ntOff + ntChallengeResponse.length;
  const usrOff = domOff + domainBytes.length;
  const wsOff = usrOff + userBytes.length;
  const keyOff = wsOff + wsBytes.length;
  const totalLen = keyOff + encryptedRandomSessionKey.length;

  const out = new Uint8Array(totalLen);
  out.set(NTLMSSP_SIG, 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, 3, true); // MessageType = 0x00000003

  const writeField = (off: number, buf: Uint8Array, ptr: number) => {
    dv.setUint16(off, buf.length, true);
    dv.setUint16(off + 2, buf.length, true);
    dv.setUint32(off + 4, ptr, true);
    if (buf.length) out.set(buf, ptr);
  };

  writeField(12, lmChallengeResponse, lmOff);
  writeField(20, ntChallengeResponse, ntOff);
  writeField(28, domainBytes, domOff);
  writeField(36, userBytes, usrOff);
  writeField(44, wsBytes, wsOff);
  writeField(52, encryptedRandomSessionKey, keyOff);
  dv.setUint32(60, flags >>> 0, true);

  return { message: out, exportedSessionKey };
}

// ── Who a client is, as the server checks it ([MS-NLMP] §3.2.5.1.2) ─────────

/** A version 2 answer: the proof, and what it proves (§2.2.2.8). */
const PROOF = 16;
const PAIRS_AT = PROOF + 28;
/** Where the third message has the code over all three. */
const MIC_AT = 72;
const MIC_PROVIDED = 0x2;

/** What is kept of a password. It opens the door as the password itself does:
 *  keep it as carefully. */
export const ntPasswordHash = (password: string): Uint8Array => md4(encodeUtf16Le(password));

/** The session's key when the client knows the password behind `ntHash`, else
 *  null. Only version 2 is accepted: the older ones can be guessed by who
 *  listens. */
export function checkNtlmAuthenticate(opts: {
  /** The client's first and third message, and ours between them. */
  readonly negotiate: Uint8Array;
  readonly challenge: Uint8Array;
  readonly authenticate: Uint8Array;
  readonly serverChallenge: Uint8Array;
  readonly ntHash: Uint8Array;
}): Uint8Array | null {
  const said = parseNtlmMessage(opts.authenticate);
  if (said?.type !== 3 || said.isAnonymous || said.ntResponse.length < PAIRS_AT) return null;
  const proof = said.ntResponse.subarray(0, PROOF);
  const proven = said.ntResponse.subarray(PROOF);
  const key = hmacMd5(opts.ntHash, encodeUtf16Le(said.user.toUpperCase() + said.domain));
  if (!constantTimeEqual(proof, hmacMd5(key, concatBytes(opts.serverChallenge, proven))))
    return null;
  const base = hmacMd5(key, proof);
  const sessionKey =
    said.flags & NTLM_FLAG.NEGOTIATE_KEY_EXCH ? rc4(base, said.encryptedRandomSessionKey) : base;
  if (sessionKey.length !== 16) return null;
  const flags = decodeAvPairs(said.ntResponse.subarray(PAIRS_AT)).find(
    ({ id }) => id === AV_ID.FLAGS,
  );
  if (((flags?.value[0] ?? 0) & MIC_PROVIDED) !== 0) {
    if (opts.authenticate.length < MIC_AT + 16) return null;
    const third = opts.authenticate.slice();
    const mic = third.slice(MIC_AT, MIC_AT + 16);
    third.fill(0, MIC_AT, MIC_AT + 16);
    const right = hmacMd5(sessionKey, concatBytes(opts.negotiate, opts.challenge, third));
    if (!constantTimeEqual(mic, right)) return null;
  }
  return sessionKey;
}

/** NTLM's signature under the first thing one side signs ([MS-NLMP] §3.4.4.2):
 *  what SPNEGO puts under its list of mechanisms. */
export function ntlmFirstSignature(
  side: "client" | "server",
  sessionKey: Uint8Array,
  flags: number,
  text: Uint8Array,
): Uint8Array {
  const way = side === "client" ? "client-to-server" : "server-to-client";
  const magic = (kind: string) =>
    new TextEncoder().encode(`session key to ${way} ${kind} key magic constant\0`);
  const strength = flags & NTLM_FLAG.NEGOTIATE_128 ? 16 : flags & NTLM_FLAG.NEGOTIATE_56 ? 7 : 5;
  const signing = md5(concatBytes(sessionKey, magic("signing")));
  const sealing = md5(concatBytes(sessionKey.subarray(0, strength), magic("sealing")));
  const sum = hmacMd5(signing, concatBytes(new Uint8Array(4), text)).subarray(0, 8);
  const checksum = flags & NTLM_FLAG.NEGOTIATE_KEY_EXCH ? rc4(sealing, sum) : sum;
  // Version 1, the checksum, the number 0.
  return concatBytes(Uint8Array.of(1, 0, 0, 0), checksum, new Uint8Array(4));
}
