// tls13.ts — Pure WebCrypto TLS 1.3 (RFC 8446) server for *.yore.internal.
//
// Zero Node-only runtime dependencies; runs in browsers, Workers, and Bun.
// Supports:
//   • TLS 1.3 (0x0304) with TLS_AES_128_GCM_SHA256 (0x1301)
//   • ECDHE X25519 (0x001d) and P-256 / secp256r1 (0x0017), plus HelloRetryRequest
//   • ECDSA P-256 + SHA-256 CertificateVerify (0x0403)
//   • SNI parsing and strict hostname gating via selectCertificate()
//   • ALPN negotiation (default ["http/1.1"])
//   • Middlebox compatibility CCS handling (RFC 8446 §D.4)
//   • Record fragmentation/reassembly, post-handshake KeyUpdate, close_notify

import type { TcpConn } from "../services.ts";
import { LastWrites } from "../last-writes.ts";
import { concatBytes, p1363ToDerSignature, toBufferSource } from "./tls-x509.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// Record content types (RFC 8446 §5.1)
const CONTENT_CHANGE_CIPHER_SPEC = 20;
const CONTENT_ALERT = 21;
const CONTENT_HANDSHAKE = 22;
const CONTENT_APPLICATION_DATA = 23;

// Handshake message types (RFC 8446 §4)
const HS_CLIENT_HELLO = 1;
const HS_SERVER_HELLO = 2;
const HS_ENCRYPTED_EXTENSIONS = 8;
const HS_CERTIFICATE = 11;
const HS_CERTIFICATE_VERIFY = 15;
const HS_FINISHED = 20;
const HS_KEY_UPDATE = 24;
const HS_MESSAGE_HASH = 254;

// Extension types
const EXT_SERVER_NAME = 0x0000;
const EXT_SUPPORTED_GROUPS = 0x000a;
const EXT_SIGNATURE_ALGORITHMS = 0x000d;
const EXT_ALPN = 0x0010;
const EXT_SUPPORTED_VERSIONS = 0x002b;
const EXT_KEY_SHARE = 0x0033;

// Protocol constants
export const TLS13_VERSION = 0x0304;
const LEGACY_VERSION_TLS12 = 0x0303;
const LEGACY_VERSION_TLS10 = 0x0301;

export const TLS_AES_128_GCM_SHA256 = 0x1301;
export const GROUP_SECP256R1 = 0x0017;
export const GROUP_X25519 = 0x001d;
export const SIG_ECDSA_SECP256R1_SHA256 = 0x0403;

// Alert levels & descriptions (RFC 8446 §6)
const ALERT_LEVEL_WARNING = 1;
const ALERT_LEVEL_FATAL = 2;

export const TLS_ALERT = {
  CLOSE_NOTIFY: 0,
  UNEXPECTED_MESSAGE: 10,
  BAD_RECORD_MAC: 20,
  RECORD_OVERFLOW: 22,
  HANDSHAKE_FAILURE: 40,
  ILLEGAL_PARAMETER: 47,
  DECODE_ERROR: 50,
  DECRYPT_ERROR: 51,
  PROTOCOL_VERSION: 70,
  INTERNAL_ERROR: 80,
  MISSING_EXTENSION: 109,
  UNRECOGNIZED_NAME: 112,
  NO_APPLICATION_PROTOCOL: 120,
} as const;

const MAX_PLAINTEXT_RECORD = 16384;
const MAX_CIPHERTEXT_RECORD = MAX_PLAINTEXT_RECORD + 256;
const MAX_HANDSHAKE_MSG = 64 * 1024;

// RFC 8446 §4.1.3 HelloRetryRequest magic random value
const HRR_RANDOM = Uint8Array.of(
  0xcf,
  0x21,
  0xad,
  0x74,
  0xe5,
  0x9a,
  0x61,
  0x11,
  0xbe,
  0x1d,
  0x8c,
  0x02,
  0x1e,
  0x65,
  0xb8,
  0x91,
  0xc2,
  0xa2,
  0x11,
  0x16,
  0x7a,
  0xbb,
  0x8c,
  0x5e,
  0x07,
  0x9e,
  0x09,
  0xe2,
  0xc8,
  0xa8,
  0x33,
  0x9c,
);

const EMPTY_BYTES = new Uint8Array(0);
const ZEROS_32 = new Uint8Array(32);
const CERT_VERIFY_CONTEXT = concatBytes(
  new Uint8Array(64).fill(0x20),
  enc.encode("TLS 1.3, server CertificateVerify"),
  Uint8Array.of(0x00),
);

export class TlsAlertError extends Error {
  constructor(
    public readonly alertDescription: number,
    message: string,
  ) {
    super(message);
    this.name = "TlsAlertError";
  }
}

export interface TlsSelectedCertificate {
  certDer: Uint8Array;
  chainDer?: readonly Uint8Array[];
  privateKey: CryptoKey;
}

export interface TlsServerOptions {
  /** Return certificate + key for the requested SNI, or null to reject with unrecognized_name. */
  selectCertificate: (sni: string) => Promise<TlsSelectedCertificate | null>;
  /** Supported ALPN protocols in server preference order (default ["http/1.1"]). */
  alpnProtocols?: readonly string[];
  /** Optional observer for received/sent alerts (diagnostics & tests). */
  onAlert?: (direction: "in" | "out", level: number, description: number) => void;
}

export interface TlsServerSession {
  /** Decrypted byte duplex compatible with TcpConn / ProxyConn.socket. */
  socket: TcpConn;
  /** Validated SNI hostname sent by the client. */
  sni: string;
  /** Negotiated ALPN protocol, or null if client did not send ALPN. */
  alpn: string | null;
  /** Negotiated cipher suite (TLS_AES_128_GCM_SHA256 = 0x1301). */
  cipherSuite: number;
  /** Negotiated ECDHE named group (X25519 or secp256r1). */
  group: number;
  /** Immediately tear down the TLS session and underlying TCP streams. */
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Byte helpers
// ---------------------------------------------------------------------------

function byteAt(buf: Uint8Array, i: number): number {
  const b = buf[i];
  if (b === undefined) throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "truncated TLS message");
  return b;
}

function u16(buf: Uint8Array, offset: number): number {
  return (byteAt(buf, offset) << 8) | byteAt(buf, offset + 1);
}

function u24(buf: Uint8Array, offset: number): number {
  return (byteAt(buf, offset) << 16) | (byteAt(buf, offset + 1) << 8) | byteAt(buf, offset + 2);
}

function putU16(n: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.of((n >> 8) & 0xff, n & 0xff);
}

function putU24(n: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.of((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= byteAt(a, i) ^ byteAt(b, i);
  }
  return diff === 0;
}

function isAllZero(buf: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < buf.length; i++) acc |= byteAt(buf, i);
  return acc === 0;
}

// ---------------------------------------------------------------------------
// TLS 1.3 Key Schedule (SHA-256 / HKDF-SHA256 / AES-128-GCM)
// ---------------------------------------------------------------------------

async function sha256(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", toBufferSource(data)));
}

async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    toBufferSource(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, toBufferSource(data)));
}

export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return hmacSha256(salt.length > 0 ? salt : ZEROS_32, ikm);
}

export async function hkdfExpandLabel(
  secret: Uint8Array,
  label: string,
  context: Uint8Array,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const fullLabel = enc.encode(`tls13 ${label}`);
  const hkdfLabel = concatBytes(
    putU16(length),
    Uint8Array.of(fullLabel.length),
    fullLabel,
    Uint8Array.of(context.length),
    context,
  );
  const out = new Uint8Array(length);
  let prev: Uint8Array<ArrayBuffer> = EMPTY_BYTES;
  let offset = 0;
  let counter = 1;
  while (offset < length) {
    prev = await hmacSha256(secret, concatBytes(prev, hkdfLabel, Uint8Array.of(counter)));
    const take = Math.min(prev.length, length - offset);
    out.set(prev.subarray(0, take), offset);
    offset += take;
    counter++;
  }
  return out;
}

export function deriveSecret(
  secret: Uint8Array,
  label: string,
  transcriptHash: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  return hkdfExpandLabel(secret, label, transcriptHash, 32);
}

interface TrafficCipherState {
  secret: Uint8Array<ArrayBuffer>;
  aesKey: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  seq: bigint;
}

async function deriveTrafficState(secret: Uint8Array<ArrayBuffer>): Promise<TrafficCipherState> {
  const [rawKey, iv] = await Promise.all([
    hkdfExpandLabel(secret, "key", EMPTY_BYTES, 16),
    hkdfExpandLabel(secret, "iv", EMPTY_BYTES, 12),
  ]);
  const aesKey = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
  return { secret, aesKey, iv, seq: 0n };
}

async function rotateTrafficState(state: TrafficCipherState): Promise<TrafficCipherState> {
  const nextSecret = await hkdfExpandLabel(state.secret, "traffic upd", EMPTY_BYTES, 32);
  return deriveTrafficState(nextSecret);
}

function makeRecordNonce(iv: Uint8Array, seq: bigint): Uint8Array<ArrayBuffer> {
  if (seq > 0xffffffffffffffffn) {
    throw new TlsAlertError(TLS_ALERT.INTERNAL_ERROR, "TLS sequence number overflow");
  }
  const nonce = new Uint8Array(iv);
  for (let i = 0; i < 8; i++) {
    const shift = BigInt((7 - i) * 8);
    nonce[4 + i] = byteAt(nonce, 4 + i) ^ Number((seq >> shift) & 0xffn);
  }
  return nonce;
}

async function encryptRecord(
  state: TrafficCipherState,
  innerType: number,
  plaintext: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const inner = concatBytes(plaintext, Uint8Array.of(innerType));
  const ctLen = inner.length + 16;
  const header = Uint8Array.of(
    CONTENT_APPLICATION_DATA,
    (LEGACY_VERSION_TLS12 >> 8) & 0xff,
    LEGACY_VERSION_TLS12 & 0xff,
    (ctLen >> 8) & 0xff,
    ctLen & 0xff,
  );
  const nonce = makeRecordNonce(state.iv, state.seq);
  state.seq += 1n;
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: header, tagLength: 128 },
      state.aesKey,
      inner,
    ),
  );
  return concatBytes(header, ct);
}

async function decryptRecord(
  state: TrafficCipherState,
  header: Uint8Array,
  ciphertext: Uint8Array,
): Promise<{ innerType: number; content: Uint8Array }> {
  if (ciphertext.length < 17) {
    throw new TlsAlertError(TLS_ALERT.BAD_RECORD_MAC, "ciphertext record too short");
  }
  const nonce = makeRecordNonce(state.iv, state.seq);
  state.seq += 1n;
  let inner: Uint8Array<ArrayBuffer>;
  try {
    inner = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: nonce,
          additionalData: toBufferSource(header),
          tagLength: 128,
        },
        state.aesKey,
        toBufferSource(ciphertext),
      ),
    );
  } catch {
    throw new TlsAlertError(TLS_ALERT.BAD_RECORD_MAC, "AEAD decryption failed");
  }
  let end = inner.length - 1;
  while (end >= 0 && byteAt(inner, end) === 0x00) end--;
  if (end < 0) {
    throw new TlsAlertError(TLS_ALERT.UNEXPECTED_MESSAGE, "TLSInnerPlaintext has no content type");
  }
  return {
    innerType: byteAt(inner, end),
    content: inner.subarray(0, end),
  };
}

function plaintextRecord(contentType: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const header = Uint8Array.of(
    contentType,
    (LEGACY_VERSION_TLS12 >> 8) & 0xff,
    LEGACY_VERSION_TLS12 & 0xff,
    (payload.length >> 8) & 0xff,
    payload.length & 0xff,
  );
  return concatBytes(header, payload);
}

function handshakeMessage(msgType: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
  return concatBytes(Uint8Array.of(msgType), putU24(body.length), body);
}

// ---------------------------------------------------------------------------
// Buffered TLS Record Reader over ReadableStream<Uint8Array>
// ---------------------------------------------------------------------------

interface RawTlsRecord {
  contentType: number;
  version: number;
  header: Uint8Array;
  payload: Uint8Array;
}

class RecordReader {
  private buf: Uint8Array = EMPTY_BYTES;
  private eof = false;

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  private async readExact(n: number): Promise<Uint8Array | null> {
    while (this.buf.length < n) {
      if (this.eof) return null;
      const { value, done } = await this.reader.read();
      if (done) {
        this.eof = true;
        return null;
      }
      if (value.length === 0) continue;
      this.buf = this.buf.length === 0 ? value : concatBytes(this.buf, value);
    }
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }

  async readRecord(encrypted: boolean): Promise<RawTlsRecord | null> {
    const header = await this.readExact(5);
    if (!header) return null;
    const contentType = byteAt(header, 0);
    const version = u16(header, 1);
    const length = u16(header, 3);
    const maxLen = encrypted ? MAX_CIPHERTEXT_RECORD : MAX_PLAINTEXT_RECORD;
    if (length > maxLen) {
      throw new TlsAlertError(
        TLS_ALERT.RECORD_OVERFLOW,
        `TLS record length ${String(length)} exceeds limit`,
      );
    }
    if (version !== LEGACY_VERSION_TLS12 && version !== LEGACY_VERSION_TLS10) {
      throw new TlsAlertError(
        TLS_ALERT.PROTOCOL_VERSION,
        `unsupported record version 0x${version.toString(16)}`,
      );
    }
    const payload = await this.readExact(length);
    if (!payload) {
      throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "unexpected EOF inside TLS record");
    }
    return { contentType, version, header, payload };
  }
}

// ---------------------------------------------------------------------------
// ClientHello Parser (RFC 8446 §4.1.2)
// ---------------------------------------------------------------------------

export interface ParsedClientHello {
  rawMessage: Uint8Array;
  legacySessionId: Uint8Array;
  cipherSuites: number[];
  supportedVersions: number[];
  sni: string | null;
  supportedGroups: number[];
  keyShares: { group: number; keyExchange: Uint8Array }[];
  signatureAlgorithms: number[];
  alpnProtocols: string[] | null;
}

export function parseClientHello(rawMessage: Uint8Array): ParsedClientHello {
  if (rawMessage.length < 4 || byteAt(rawMessage, 0) !== HS_CLIENT_HELLO) {
    throw new TlsAlertError(TLS_ALERT.UNEXPECTED_MESSAGE, "expected ClientHello");
  }
  const bodyLen = u24(rawMessage, 1);
  if (4 + bodyLen !== rawMessage.length) {
    throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "ClientHello length mismatch");
  }
  let pos = 4;
  // legacy_version (2) + random (32)
  if (pos + 34 > rawMessage.length) {
    throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "ClientHello too short");
  }
  pos += 34;

  const sessionIdLen = byteAt(rawMessage, pos);
  pos += 1;
  if (sessionIdLen > 32 || pos + sessionIdLen > rawMessage.length) {
    throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid ClientHello session_id");
  }
  const legacySessionId = rawMessage.slice(pos, pos + sessionIdLen);
  pos += sessionIdLen;

  const csLen = u16(rawMessage, pos);
  pos += 2;
  if (csLen === 0 || csLen % 2 !== 0 || pos + csLen > rawMessage.length) {
    throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid ClientHello cipher_suites");
  }
  const cipherSuites: number[] = [];
  for (let end = pos + csLen; pos < end; pos += 2) {
    cipherSuites.push(u16(rawMessage, pos));
  }

  const compLen = byteAt(rawMessage, pos);
  pos += 1;
  if (compLen === 0 || pos + compLen > rawMessage.length) {
    throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid ClientHello compression_methods");
  }
  let hasNullCompression = false;
  for (let i = 0; i < compLen; i++) {
    if (byteAt(rawMessage, pos + i) === 0x00) hasNullCompression = true;
  }
  if (!hasNullCompression) {
    throw new TlsAlertError(TLS_ALERT.ILLEGAL_PARAMETER, "ClientHello missing null compression");
  }
  pos += compLen;

  const supportedVersions: number[] = [];
  const supportedGroups: number[] = [];
  const keyShares: { group: number; keyExchange: Uint8Array }[] = [];
  const signatureAlgorithms: number[] = [];
  let sni: string | null = null;
  let alpnProtocols: string[] | null = null;

  if (pos < rawMessage.length) {
    const extTotalLen = u16(rawMessage, pos);
    pos += 2;
    if (pos + extTotalLen !== rawMessage.length) {
      throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid ClientHello extensions length");
    }
    const extEnd = pos + extTotalLen;
    while (pos < extEnd) {
      const extType = u16(rawMessage, pos);
      const extLen = u16(rawMessage, pos + 2);
      pos += 4;
      if (pos + extLen > extEnd) {
        throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "truncated ClientHello extension");
      }
      const extData = rawMessage.subarray(pos, pos + extLen);
      pos += extLen;

      if (extType === EXT_SERVER_NAME) {
        if (extData.length < 2) {
          throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid SNI extension");
        }
        const listLen = u16(extData, 0);
        if (2 + listLen !== extData.length) {
          throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "SNI list length mismatch");
        }
        let sPos = 2;
        while (sPos < extData.length) {
          const nameType = byteAt(extData, sPos);
          const nameLen = u16(extData, sPos + 1);
          sPos += 3;
          if (sPos + nameLen > extData.length) {
            throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "truncated SNI entry");
          }
          if (nameType === 0) {
            sni = dec.decode(extData.subarray(sPos, sPos + nameLen));
          }
          sPos += nameLen;
        }
      } else if (extType === EXT_SUPPORTED_VERSIONS) {
        const listLen = byteAt(extData, 0);
        if (listLen < 2 || listLen % 2 !== 0 || 1 + listLen !== extData.length) {
          throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid supported_versions extension");
        }
        for (let i = 1; i < extData.length; i += 2) {
          supportedVersions.push(u16(extData, i));
        }
      } else if (extType === EXT_SUPPORTED_GROUPS) {
        const listLen = u16(extData, 0);
        if (listLen % 2 !== 0 || 2 + listLen !== extData.length) {
          throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid supported_groups extension");
        }
        for (let i = 2; i < extData.length; i += 2) {
          supportedGroups.push(u16(extData, i));
        }
      } else if (extType === EXT_SIGNATURE_ALGORITHMS) {
        const listLen = u16(extData, 0);
        if (listLen % 2 !== 0 || 2 + listLen !== extData.length) {
          throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid signature_algorithms extension");
        }
        for (let i = 2; i < extData.length; i += 2) {
          signatureAlgorithms.push(u16(extData, i));
        }
      } else if (extType === EXT_KEY_SHARE) {
        const listLen = u16(extData, 0);
        if (2 + listLen !== extData.length) {
          throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid key_share extension");
        }
        let kPos = 2;
        while (kPos < extData.length) {
          const group = u16(extData, kPos);
          const keLen = u16(extData, kPos + 2);
          kPos += 4;
          if (kPos + keLen > extData.length) {
            throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "truncated key_share entry");
          }
          keyShares.push({ group, keyExchange: extData.slice(kPos, kPos + keLen) });
          kPos += keLen;
        }
      } else if (extType === EXT_ALPN) {
        const listLen = u16(extData, 0);
        if (listLen === 0 || 2 + listLen !== extData.length) {
          throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid ALPN extension");
        }
        alpnProtocols = [];
        let aPos = 2;
        while (aPos < extData.length) {
          const pLen = byteAt(extData, aPos);
          aPos += 1;
          if (pLen === 0 || aPos + pLen > extData.length) {
            throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid ALPN entry");
          }
          alpnProtocols.push(dec.decode(extData.subarray(aPos, aPos + pLen)));
          aPos += pLen;
        }
      }
    }
  }

  return {
    rawMessage,
    legacySessionId,
    cipherSuites,
    supportedVersions,
    sni,
    supportedGroups,
    keyShares,
    signatureAlgorithms,
    alpnProtocols,
  };
}

// ---------------------------------------------------------------------------
// ECDHE Key Exchange (WebCrypto X25519 + P-256)
// ---------------------------------------------------------------------------

let x25519SupportedCache: boolean | null = null;

async function isWebCryptoX25519Supported(): Promise<boolean> {
  if (x25519SupportedCache !== null) return x25519SupportedCache;
  try {
    await crypto.subtle.generateKey("X25519", true, ["deriveBits"]);
    x25519SupportedCache = true;
  } catch {
    x25519SupportedCache = false;
  }
  return x25519SupportedCache;
}

async function computeEcdhe(
  group: number,
  clientKeyExchange: Uint8Array,
): Promise<{ serverPublicKey: Uint8Array<ArrayBuffer>; sharedSecret: Uint8Array<ArrayBuffer> }> {
  if (group === GROUP_X25519) {
    if (clientKeyExchange.length !== 32) {
      throw new TlsAlertError(TLS_ALERT.ILLEGAL_PARAMETER, "X25519 key_share must be 32 bytes");
    }
    const peerPub = await crypto.subtle.importKey(
      "raw",
      toBufferSource(clientKeyExchange),
      "X25519",
      false,
      [],
    );
    const kp = await crypto.subtle.generateKey("X25519", true, ["deriveBits"]);
    const serverPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const sharedSecret = new Uint8Array(
      await crypto.subtle.deriveBits({ name: "X25519", public: peerPub }, kp.privateKey, 256),
    );
    if (isAllZero(sharedSecret)) {
      throw new TlsAlertError(TLS_ALERT.ILLEGAL_PARAMETER, "X25519 shared secret is all zeros");
    }
    return { serverPublicKey, sharedSecret };
  }

  if (group === GROUP_SECP256R1) {
    if (clientKeyExchange.length !== 65 || byteAt(clientKeyExchange, 0) !== 0x04) {
      throw new TlsAlertError(
        TLS_ALERT.ILLEGAL_PARAMETER,
        "P-256 key_share must be 65-byte uncompressed point",
      );
    }
    let peerPub: CryptoKey;
    try {
      peerPub = await crypto.subtle.importKey(
        "raw",
        toBufferSource(clientKeyExchange),
        { name: "ECDH", namedCurve: "P-256" },
        false,
        [],
      );
    } catch {
      throw new TlsAlertError(TLS_ALERT.ILLEGAL_PARAMETER, "invalid P-256 peer public key");
    }
    const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ]);
    const serverPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const sharedSecret = new Uint8Array(
      await crypto.subtle.deriveBits({ name: "ECDH", public: peerPub }, kp.privateKey, 256),
    );
    return { serverPublicKey, sharedSecret };
  }

  throw new TlsAlertError(
    TLS_ALERT.HANDSHAKE_FAILURE,
    `unsupported ECDHE group 0x${group.toString(16)}`,
  );
}

// ---------------------------------------------------------------------------
// Server Handshake Message Builders
// ---------------------------------------------------------------------------

function buildExtensionBytes(extType: number, data: Uint8Array): Uint8Array<ArrayBuffer> {
  return concatBytes(putU16(extType), putU16(data.length), data);
}

function buildServerHello(opts: {
  random: Uint8Array;
  legacySessionId: Uint8Array;
  group: number;
  serverPublicKey?: Uint8Array;
}): Uint8Array<ArrayBuffer> {
  const supportedVersionsExt = buildExtensionBytes(EXT_SUPPORTED_VERSIONS, putU16(TLS13_VERSION));
  const keyShareData = opts.serverPublicKey
    ? concatBytes(putU16(opts.group), putU16(opts.serverPublicKey.length), opts.serverPublicKey)
    : putU16(opts.group); // HelloRetryRequest carries selected_group only
  const keyShareExt = buildExtensionBytes(EXT_KEY_SHARE, keyShareData);
  const exts = concatBytes(supportedVersionsExt, keyShareExt);

  const body = concatBytes(
    putU16(LEGACY_VERSION_TLS12),
    opts.random,
    Uint8Array.of(opts.legacySessionId.length),
    opts.legacySessionId,
    putU16(TLS_AES_128_GCM_SHA256),
    Uint8Array.of(0x00), // legacy_compression_method
    putU16(exts.length),
    exts,
  );
  return handshakeMessage(HS_SERVER_HELLO, body);
}

function buildEncryptedExtensions(alpn: string | null): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [buildExtensionBytes(EXT_SERVER_NAME, EMPTY_BYTES)];
  if (alpn !== null) {
    const protoBytes = enc.encode(alpn);
    const alpnList = concatBytes(Uint8Array.of(protoBytes.length), protoBytes);
    parts.push(buildExtensionBytes(EXT_ALPN, concatBytes(putU16(alpnList.length), alpnList)));
  }
  const exts = concatBytes(...parts);
  return handshakeMessage(HS_ENCRYPTED_EXTENSIONS, concatBytes(putU16(exts.length), exts));
}

function buildCertificateMessage(
  certDer: Uint8Array,
  chainDer: readonly Uint8Array[] = [],
): Uint8Array<ArrayBuffer> {
  const entries: Uint8Array[] = [];
  for (const cert of [certDer, ...chainDer]) {
    entries.push(concatBytes(putU24(cert.length), cert, putU16(0)));
  }
  const listBytes = concatBytes(...entries);
  const body = concatBytes(
    Uint8Array.of(0x00), // empty certificate_request_context
    putU24(listBytes.length),
    listBytes,
  );
  return handshakeMessage(HS_CERTIFICATE, body);
}

async function buildCertificateVerify(
  transcriptHash: Uint8Array,
  privateKey: CryptoKey,
): Promise<Uint8Array<ArrayBuffer>> {
  const toSign = concatBytes(CERT_VERIFY_CONTEXT, transcriptHash);
  const p1363Sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, toSign),
  );
  const derSig = p1363ToDerSignature(p1363Sig);
  const body = concatBytes(putU16(SIG_ECDSA_SECP256R1_SHA256), putU16(derSig.length), derSig);
  return handshakeMessage(HS_CERTIFICATE_VERIFY, body);
}

async function buildFinished(
  trafficSecret: Uint8Array,
  transcriptHash: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const finishedKey = await hkdfExpandLabel(trafficSecret, "finished", EMPTY_BYTES, 32);
  const verifyData = await hmacSha256(finishedKey, transcriptHash);
  return handshakeMessage(HS_FINISHED, verifyData);
}

// ---------------------------------------------------------------------------
// Handshake Buffer Helper (handles messages split across or coalesced in records)
// ---------------------------------------------------------------------------

class HandshakeStream {
  private buf: Uint8Array = EMPTY_BYTES;

  push(chunk: Uint8Array): void {
    this.buf = this.buf.length === 0 ? chunk : concatBytes(this.buf, chunk);
    if (this.buf.length > MAX_HANDSHAKE_MSG) {
      throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "handshake message exceeds limit");
    }
  }

  takeMessage(): Uint8Array | null {
    if (this.buf.length < 4) return null;
    const len = u24(this.buf, 1);
    if (len > MAX_HANDSHAKE_MSG) {
      throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "handshake message exceeds limit");
    }
    const total = 4 + len;
    if (this.buf.length < total) return null;
    const msg = this.buf.slice(0, total);
    this.buf = this.buf.slice(total);
    return msg;
  }

  hasPending(): boolean {
    return this.buf.length > 0;
  }
}

// ---------------------------------------------------------------------------
// Main TLS 1.3 Server Handshake & Encrypted Stream Wrapper
// ---------------------------------------------------------------------------

/**
 * Perform a TLS 1.3 server handshake over `rawSocket` and return a decrypted
 * `TcpConn` session ready to hand directly to an application protocol handler.
 */
export async function acceptTls13Connection(
  rawSocket: TcpConn,
  opts: TlsServerOptions,
): Promise<TlsServerSession> {
  const rawReader = rawSocket.readable.getReader();
  const rawWriter = rawSocket.writable.getWriter();
  const last = new LastWrites(rawWriter, () => rawSocket.abort?.());
  const recordReader = new RecordReader(rawReader);
  const alpnOffered = opts.alpnProtocols ?? ["http/1.1"];

  let serverWriteCipher: TrafficCipherState | null = null;
  let clientReadCipher: TrafficCipherState | null = null;
  let closed = false;
  let writeChain: Promise<void> = Promise.resolve();

  const enqueueRawWrite = (fn: () => Promise<void>): Promise<void> => {
    const next = writeChain.then(fn);
    writeChain = next.catch(() => {});
    return next;
  };

  const sendAlert = async (level: number, description: number): Promise<void> => {
    opts.onAlert?.("out", level, description);
    const payload = Uint8Array.of(level, description);
    await enqueueRawWrite(async () => {
      if (closed) return;
      const bytes = serverWriteCipher
        ? await encryptRecord(serverWriteCipher, CONTENT_ALERT, payload)
        : plaintextRecord(CONTENT_ALERT, payload);
      await last.write(bytes);
    });
  };

  const closeRaw = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    last.wait();
    try {
      await writeChain;
    } catch {
      /* ignore */
    }
    try {
      await last.close();
    } catch {
      /* ignore */
    }
    try {
      await rawReader.cancel();
    } catch {
      /* ignore */
    }
    try {
      rawWriter.releaseLock();
    } catch {
      /* ignore */
    }
    try {
      rawReader.releaseLock();
    } catch {
      /* ignore */
    }
  };

  const readPlaintextHandshakeMessage = async (hs: HandshakeStream): Promise<Uint8Array> => {
    for (;;) {
      const ready = hs.takeMessage();
      if (ready) return ready;
      const rec = await recordReader.readRecord(false);
      if (!rec) {
        throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "unexpected EOF during TLS handshake");
      }
      if (rec.contentType === CONTENT_CHANGE_CIPHER_SPEC) {
        // Middlebox compatibility CCS (RFC 8446 §D.4)
        if (rec.payload.length !== 1 || byteAt(rec.payload, 0) !== 0x01) {
          throw new TlsAlertError(TLS_ALERT.UNEXPECTED_MESSAGE, "invalid change_cipher_spec");
        }
        continue;
      }
      if (rec.contentType === CONTENT_ALERT) {
        const level = rec.payload.length >= 2 ? byteAt(rec.payload, 0) : ALERT_LEVEL_FATAL;
        const desc = rec.payload.length >= 2 ? byteAt(rec.payload, 1) : TLS_ALERT.DECODE_ERROR;
        opts.onAlert?.("in", level, desc);
        throw new TlsAlertError(desc, `peer sent TLS alert ${String(desc)}`);
      }
      if (rec.contentType !== CONTENT_HANDSHAKE) {
        throw new TlsAlertError(
          TLS_ALERT.UNEXPECTED_MESSAGE,
          `unexpected record type ${String(rec.contentType)}`,
        );
      }
      hs.push(rec.payload);
    }
  };

  const readEncryptedHandshakeMessage = async (hs: HandshakeStream): Promise<Uint8Array> => {
    for (;;) {
      const ready = hs.takeMessage();
      if (ready) return ready;
      const rec = await recordReader.readRecord(true);
      if (!rec) {
        throw new TlsAlertError(
          TLS_ALERT.DECODE_ERROR,
          "unexpected EOF waiting for encrypted handshake",
        );
      }
      if (rec.contentType === CONTENT_CHANGE_CIPHER_SPEC) {
        if (rec.payload.length !== 1 || byteAt(rec.payload, 0) !== 0x01) {
          throw new TlsAlertError(TLS_ALERT.UNEXPECTED_MESSAGE, "invalid change_cipher_spec");
        }
        continue;
      }
      if (rec.contentType === CONTENT_ALERT) {
        const level = rec.payload.length >= 2 ? byteAt(rec.payload, 0) : ALERT_LEVEL_FATAL;
        const desc = rec.payload.length >= 2 ? byteAt(rec.payload, 1) : TLS_ALERT.DECODE_ERROR;
        opts.onAlert?.("in", level, desc);
        throw new TlsAlertError(desc, `peer sent plaintext alert ${String(desc)}`);
      }
      if (rec.contentType !== CONTENT_APPLICATION_DATA || !clientReadCipher) {
        throw new TlsAlertError(
          TLS_ALERT.UNEXPECTED_MESSAGE,
          `expected encrypted TLS record, got ${String(rec.contentType)}`,
        );
      }
      const { innerType, content } = await decryptRecord(clientReadCipher, rec.header, rec.payload);
      if (innerType === CONTENT_ALERT) {
        const level = content.length >= 2 ? byteAt(content, 0) : ALERT_LEVEL_FATAL;
        const desc = content.length >= 2 ? byteAt(content, 1) : TLS_ALERT.DECODE_ERROR;
        opts.onAlert?.("in", level, desc);
        throw new TlsAlertError(desc, `peer sent encrypted alert ${String(desc)}`);
      }
      if (innerType !== CONTENT_HANDSHAKE) {
        throw new TlsAlertError(
          TLS_ALERT.UNEXPECTED_MESSAGE,
          `expected handshake inner type, got ${String(innerType)}`,
        );
      }
      hs.push(content);
    }
  };

  try {
    const hsPlain = new HandshakeStream();
    const ch1Raw = await readPlaintextHandshakeMessage(hsPlain);
    let ch = parseClientHello(ch1Raw);

    // Validate TLS 1.3 version & cipher suite & signature algorithm
    if (!ch.supportedVersions.includes(TLS13_VERSION)) {
      throw new TlsAlertError(TLS_ALERT.PROTOCOL_VERSION, "client does not offer TLS 1.3");
    }
    if (!ch.cipherSuites.includes(TLS_AES_128_GCM_SHA256)) {
      throw new TlsAlertError(
        TLS_ALERT.HANDSHAKE_FAILURE,
        "client does not offer TLS_AES_128_GCM_SHA256",
      );
    }
    if (
      ch.signatureAlgorithms.length > 0 &&
      !ch.signatureAlgorithms.includes(SIG_ECDSA_SECP256R1_SHA256)
    ) {
      throw new TlsAlertError(
        TLS_ALERT.HANDSHAKE_FAILURE,
        "client does not support ecdsa_secp256r1_sha256",
      );
    }

    // Strict SNI check BEFORE minting any certificate
    if (!ch.sni) {
      throw new TlsAlertError(TLS_ALERT.UNRECOGNIZED_NAME, "SNI server_name is required");
    }
    const sni = ch.sni;
    const selectedCert = await opts.selectCertificate(sni);
    if (!selectedCert) {
      throw new TlsAlertError(
        TLS_ALERT.UNRECOGNIZED_NAME,
        `SNI "${sni}" rejected by certificate policy`,
      );
    }

    // ALPN negotiation (RFC 7301)
    let negotiatedAlpn: string | null = null;
    if (ch.alpnProtocols !== null) {
      for (const candidate of alpnOffered) {
        if (ch.alpnProtocols.includes(candidate)) {
          negotiatedAlpn = candidate;
          break;
        }
      }
      if (negotiatedAlpn === null) {
        throw new TlsAlertError(
          TLS_ALERT.NO_APPLICATION_PROTOCOL,
          `no common ALPN protocol (client offered: ${ch.alpnProtocols.join(", ")})`,
        );
      }
    }

    // Group & key_share selection (with HelloRetryRequest fallback)
    const x25519Ok = await isWebCryptoX25519Supported();
    const preferredGroups = x25519Ok ? [GROUP_X25519, GROUP_SECP256R1] : [GROUP_SECP256R1];

    const pickKeyShare = (shares: readonly { group: number; keyExchange: Uint8Array }[]) => {
      for (const g of preferredGroups) {
        const match = shares.find((s) => s.group === g);
        if (match) return match;
      }
      return null;
    };

    const transcriptParts: Uint8Array[] = [ch.rawMessage];
    let chosenShare = pickKeyShare(ch.keyShares);

    if (!chosenShare) {
      // Check if client supports any of our groups and issue HelloRetryRequest
      const retryGroup = preferredGroups.find((g) => ch.supportedGroups.includes(g));
      if (retryGroup === undefined) {
        throw new TlsAlertError(TLS_ALERT.HANDSHAKE_FAILURE, "no mutually supported ECDHE group");
      }
      const ch1Hash = await sha256(ch.rawMessage);
      const hrr = buildServerHello({
        random: HRR_RANDOM,
        legacySessionId: ch.legacySessionId,
        group: retryGroup,
      });
      // Replace CH1 with synthetic message_hash per RFC 8446 §4.4.1
      transcriptParts.length = 0;
      transcriptParts.push(handshakeMessage(HS_MESSAGE_HASH, ch1Hash), hrr);

      const hrrRecords: Uint8Array[] = [plaintextRecord(CONTENT_HANDSHAKE, hrr)];
      if (ch.legacySessionId.length > 0) {
        hrrRecords.push(plaintextRecord(CONTENT_CHANGE_CIPHER_SPEC, Uint8Array.of(0x01)));
      }
      await enqueueRawWrite(() => last.write(concatBytes(...hrrRecords)));

      const ch2Raw = await readPlaintextHandshakeMessage(hsPlain);
      ch = parseClientHello(ch2Raw);
      transcriptParts.push(ch.rawMessage);
      chosenShare = ch.keyShares.find((s) => s.group === retryGroup) ?? null;
      if (!chosenShare) {
        throw new TlsAlertError(
          TLS_ALERT.ILLEGAL_PARAMETER,
          "ClientHello2 missing requested key_share",
        );
      }
    }

    // Compute ECDHE shared secret
    const { serverPublicKey, sharedSecret } = await computeEcdhe(
      chosenShare.group,
      chosenShare.keyExchange,
    );

    // Send ServerHello (+ optional middlebox compatibility CCS)
    const serverRandom = new Uint8Array(32);
    crypto.getRandomValues(serverRandom);
    const serverHello = buildServerHello({
      random: serverRandom,
      legacySessionId: ch.legacySessionId,
      group: chosenShare.group,
      serverPublicKey,
    });
    transcriptParts.push(serverHello);

    const shOut: Uint8Array[] = [plaintextRecord(CONTENT_HANDSHAKE, serverHello)];
    if (ch.legacySessionId.length > 0) {
      shOut.push(plaintextRecord(CONTENT_CHANGE_CIPHER_SPEC, Uint8Array.of(0x01)));
    }
    await enqueueRawWrite(() => last.write(concatBytes(...shOut)));

    // Derive handshake keys (RFC 8446 §7.1)
    const emptyHash = await sha256(EMPTY_BYTES);
    const earlySecret = await hkdfExtract(ZEROS_32, ZEROS_32);
    const derivedEarly = await deriveSecret(earlySecret, "derived", emptyHash);
    const handshakeSecret = await hkdfExtract(derivedEarly, sharedSecret);

    const chShHash = await sha256(concatBytes(...transcriptParts));
    const clientHsSecret = await deriveSecret(handshakeSecret, "c hs traffic", chShHash);
    const serverHsSecret = await deriveSecret(handshakeSecret, "s hs traffic", chShHash);

    serverWriteCipher = await deriveTrafficState(serverHsSecret);
    clientReadCipher = await deriveTrafficState(clientHsSecret);

    // Build encrypted server flight: EncryptedExtensions, Certificate, CertificateVerify, Finished
    const ee = buildEncryptedExtensions(negotiatedAlpn);
    transcriptParts.push(ee);

    const certMsg = buildCertificateMessage(selectedCert.certDer, selectedCert.chainDer);
    transcriptParts.push(certMsg);

    const preCvHash = await sha256(concatBytes(...transcriptParts));
    const certVerify = await buildCertificateVerify(preCvHash, selectedCert.privateKey);
    transcriptParts.push(certVerify);

    const preSfHash = await sha256(concatBytes(...transcriptParts));
    const serverFinished = await buildFinished(serverHsSecret, preSfHash);
    transcriptParts.push(serverFinished);

    // Fragment encrypted handshake flight into <= MAX_PLAINTEXT_RECORD records
    const hsFlight = concatBytes(ee, certMsg, certVerify, serverFinished);
    const activeServerHsCipher = serverWriteCipher;
    const encryptedFlightRecords: Uint8Array[] = [];
    for (let offset = 0; offset < hsFlight.length; offset += MAX_PLAINTEXT_RECORD) {
      const slice = hsFlight.subarray(
        offset,
        Math.min(offset + MAX_PLAINTEXT_RECORD, hsFlight.length),
      );
      encryptedFlightRecords.push(
        await encryptRecord(activeServerHsCipher, CONTENT_HANDSHAKE, slice),
      );
    }
    await enqueueRawWrite(() => last.write(concatBytes(...encryptedFlightRecords)));

    // Derive application traffic secrets (RFC 8446 §7.1)
    const sfHash = await sha256(concatBytes(...transcriptParts));
    const derivedHs = await deriveSecret(handshakeSecret, "derived", emptyHash);
    const masterSecret = await hkdfExtract(derivedHs, ZEROS_32);
    const clientAppSecret = await deriveSecret(masterSecret, "c ap traffic", sfHash);
    const serverAppSecret = await deriveSecret(masterSecret, "s ap traffic", sfHash);

    // Switch server write key to application traffic immediately after Server Finished
    serverWriteCipher = await deriveTrafficState(serverAppSecret);

    // Read & verify Client Finished under client handshake traffic key
    const hsEnc = new HandshakeStream();
    const clientFinMsg = await readEncryptedHandshakeMessage(hsEnc);
    if (byteAt(clientFinMsg, 0) !== HS_FINISHED || clientFinMsg.length !== 36) {
      throw new TlsAlertError(TLS_ALERT.UNEXPECTED_MESSAGE, "expected Client Finished");
    }
    if (hsEnc.hasPending()) {
      throw new TlsAlertError(TLS_ALERT.UNEXPECTED_MESSAGE, "unexpected trailing handshake bytes");
    }
    const clientFinKey = await hkdfExpandLabel(clientHsSecret, "finished", EMPTY_BYTES, 32);
    const expectedVerify = await hmacSha256(clientFinKey, sfHash);
    const actualVerify = clientFinMsg.subarray(4, 36);
    if (!constantTimeEqual(expectedVerify, actualVerify)) {
      throw new TlsAlertError(TLS_ALERT.DECRYPT_ERROR, "Client Finished verification failed");
    }

    // Switch client read key to application traffic
    clientReadCipher = await deriveTrafficState(clientAppSecret);

    // -----------------------------------------------------------------------
    // Post-handshake full-duplex application streams
    // -----------------------------------------------------------------------

    let appWriteClosed = false;
    const postHandshakeStream = new HandshakeStream();

    const decryptedReadable = new ReadableStream<Uint8Array>({
      start(controller) {
        void (async () => {
          try {
            for (;;) {
              if (closed) break;
              const rec = await recordReader.readRecord(true);
              if (!rec) break;

              if (rec.contentType === CONTENT_ALERT) {
                const level = rec.payload.length >= 2 ? byteAt(rec.payload, 0) : ALERT_LEVEL_FATAL;
                const desc =
                  rec.payload.length >= 2 ? byteAt(rec.payload, 1) : TLS_ALERT.DECODE_ERROR;
                opts.onAlert?.("in", level, desc);
                if (desc === TLS_ALERT.CLOSE_NOTIFY) break;
                throw new TlsAlertError(desc, `peer sent alert ${String(desc)}`);
              }
              if (rec.contentType !== CONTENT_APPLICATION_DATA || !clientReadCipher) {
                throw new TlsAlertError(
                  TLS_ALERT.UNEXPECTED_MESSAGE,
                  `unexpected post-handshake record type ${String(rec.contentType)}`,
                );
              }

              const { innerType, content } = await decryptRecord(
                clientReadCipher,
                rec.header,
                rec.payload,
              );

              if (innerType === CONTENT_APPLICATION_DATA) {
                if (content.length > 0) {
                  controller.enqueue(new Uint8Array(content));
                }
              } else if (innerType === CONTENT_ALERT) {
                const level = content.length >= 2 ? byteAt(content, 0) : ALERT_LEVEL_FATAL;
                const desc = content.length >= 2 ? byteAt(content, 1) : TLS_ALERT.DECODE_ERROR;
                opts.onAlert?.("in", level, desc);
                if (desc === TLS_ALERT.CLOSE_NOTIFY) {
                  break;
                }
                throw new TlsAlertError(desc, `peer sent fatal alert ${String(desc)}`);
              } else if (innerType === CONTENT_HANDSHAKE) {
                postHandshakeStream.push(content);
                let msg: Uint8Array | null;
                while ((msg = postHandshakeStream.takeMessage()) !== null) {
                  const msgType = byteAt(msg, 0);
                  if (msgType === HS_KEY_UPDATE) {
                    if (msg.length !== 5) {
                      throw new TlsAlertError(TLS_ALERT.DECODE_ERROR, "invalid KeyUpdate length");
                    }
                    const requestUpdate = byteAt(msg, 4);
                    if (requestUpdate !== 0 && requestUpdate !== 1) {
                      throw new TlsAlertError(
                        TLS_ALERT.ILLEGAL_PARAMETER,
                        `invalid KeyUpdate request_update ${String(requestUpdate)}`,
                      );
                    }
                    // Rotate client read keys immediately for subsequent records
                    clientReadCipher = await rotateTrafficState(clientReadCipher);
                    if (requestUpdate === 1) {
                      // Reply with KeyUpdate(0) under OLD server write key, then rotate write key
                      await enqueueRawWrite(async () => {
                        if (closed || appWriteClosed || !serverWriteCipher) return;
                        const reply = handshakeMessage(HS_KEY_UPDATE, Uint8Array.of(0));
                        const record = await encryptRecord(
                          serverWriteCipher,
                          CONTENT_HANDSHAKE,
                          reply,
                        );
                        await last.write(record);
                        serverWriteCipher = await rotateTrafficState(serverWriteCipher);
                      });
                    }
                  } else {
                    throw new TlsAlertError(
                      TLS_ALERT.UNEXPECTED_MESSAGE,
                      `unexpected post-handshake message type ${String(msgType)}`,
                    );
                  }
                }
              } else {
                throw new TlsAlertError(
                  TLS_ALERT.UNEXPECTED_MESSAGE,
                  `unexpected inner content type ${String(innerType)}`,
                );
              }
            }
            try {
              controller.close();
            } catch {
              /* stream already closed/cancelled */
            }
          } catch (err: unknown) {
            last.wait();
            if (err instanceof TlsAlertError && !closed && !appWriteClosed) {
              await sendAlert(ALERT_LEVEL_FATAL, err.alertDescription).catch(() => {});
            }
            try {
              controller.error(err);
            } catch {
              /* ignore */
            }
            await closeRaw();
          }
        })();
      },
      cancel() {
        // Peer or consumer cancelled reads; leave half-close write path intact unless closed.
      },
    });

    const decryptedWritable = new WritableStream<Uint8Array>({
      async write(chunk) {
        if (closed || appWriteClosed) {
          throw new Error("TLS stream is closed");
        }
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        await enqueueRawWrite(async () => {
          if (closed || appWriteClosed || !serverWriteCipher) return;
          for (let offset = 0; offset < bytes.length; offset += MAX_PLAINTEXT_RECORD) {
            const slice = bytes.subarray(
              offset,
              Math.min(offset + MAX_PLAINTEXT_RECORD, bytes.length),
            );
            const record = await encryptRecord(serverWriteCipher, CONTENT_APPLICATION_DATA, slice);
            await last.write(record);
          }
        });
      },
      async close() {
        if (appWriteClosed || closed) return;
        appWriteClosed = true;
        last.wait();
        try {
          await sendAlert(ALERT_LEVEL_WARNING, TLS_ALERT.CLOSE_NOTIFY);
        } catch {
          /* ignore */
        }
        await enqueueRawWrite(async () => {
          try {
            await last.close();
          } catch {
            /* ignore */
          }
        });
      },
      async abort() {
        appWriteClosed = true;
        await closeRaw();
      },
    });

    return {
      socket: {
        readable: decryptedReadable,
        writable: decryptedWritable,
        local: rawSocket.local,
        remote: rawSocket.remote,
        abort: () => rawSocket.abort?.(),
      },
      sni,
      alpn: negotiatedAlpn,
      cipherSuite: TLS_AES_128_GCM_SHA256,
      group: chosenShare.group,
      close: closeRaw,
    };
  } catch (err: unknown) {
    const desc = err instanceof TlsAlertError ? err.alertDescription : TLS_ALERT.INTERNAL_ERROR;
    last.wait();
    await sendAlert(ALERT_LEVEL_FATAL, desc).catch(() => {});
    await closeRaw();
    throw err;
  }
}
