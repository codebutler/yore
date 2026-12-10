// tls-x509.ts — Pure WebCrypto X.509 v3 certificate & ASN.1 DER/PEM builder
// for the per-profile Yore Local CA and *.yore.internal leaf certificates.
//
// Zero Node-only runtime dependencies; runs identically in browsers, Workers,
// and Bun tests. Uses ECDSA P-256 + SHA-256 (ecdsa-with-SHA256, RFC 5758).

const enc = new TextEncoder();

export const DEFAULT_TLS_ZONES: readonly string[] = ["yore.internal"];
export const DEFAULT_CA_COMMON_NAME = "Yore Local CA";
export const DEFAULT_CA_ORG = "Yore";
const CA_VALIDITY_DAYS = 3650; // ~10 years
const LEAF_VALIDITY_DAYS = 90;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const VALID_DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return new Uint8Array(bytes);
}

function byteAt(bytes: Uint8Array, index: number): number {
  const b = bytes[index];
  if (b === undefined) {
    throw new RangeError(`tls-x509: byte index ${String(index)} out of bounds`);
  }
  return b;
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Normalize a DNS hostname (lowercase, strip optional trailing dot). */
export function normalizeTlsHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, "");
}

/**
 * True iff `hostname` is a valid DNS hostname equal to or strictly under one
 * of `allowedZones` (default `["yore.internal"]`).
 *
 * Rejects public domains, IP literals, wildcards, control characters, empty
 * strings, and labels violating RFC 1123 so the local CA never mints certs
 * for arbitrary clearnet domains.
 */
export function isAllowedTlsHostname(
  hostname: string,
  allowedZones: readonly string[] = DEFAULT_TLS_ZONES,
): boolean {
  const normalized = normalizeTlsHostname(hostname);
  if (!normalized || normalized.length > 253) return false;
  if (normalized.includes("*") || normalized.includes(":")) return false;

  const labels = normalized.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!VALID_DNS_LABEL.test(label)) return false;
  }
  // Reject all-numeric final TLD / IPv4-like strings.
  const lastLabel = labels[labels.length - 1];
  if (!lastLabel || /^\d+$/.test(lastLabel)) return false;

  for (const rawZone of allowedZones) {
    const zone = normalizeTlsHostname(rawZone);
    if (!zone) continue;
    if (normalized === zone || normalized.endsWith(`.${zone}`)) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Minimal ASN.1 DER primitives
// ---------------------------------------------------------------------------

function derLength(len: number): Uint8Array<ArrayBuffer> {
  if (len < 0x80) return Uint8Array.of(len);
  if (len <= 0xff) return Uint8Array.of(0x81, len);
  if (len <= 0xffff) return Uint8Array.of(0x82, (len >> 8) & 0xff, len & 0xff);
  if (len <= 0xffffff) {
    return Uint8Array.of(0x83, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff);
  }
  return Uint8Array.of(
    0x84,
    (len >>> 24) & 0xff,
    (len >>> 16) & 0xff,
    (len >>> 8) & 0xff,
    len & 0xff,
  );
}

export function derTag(tag: number, content: Uint8Array): Uint8Array<ArrayBuffer> {
  return concatBytes(Uint8Array.of(tag), derLength(content.length), content);
}

export function derSequence(...items: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  return derTag(0x30, concatBytes(...items));
}

export function derSet(...items: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  return derTag(0x31, concatBytes(...items));
}

export function derBoolean(value: boolean): Uint8Array<ArrayBuffer> {
  return derTag(0x01, Uint8Array.of(value ? 0xff : 0x00));
}

/** Encode a non-negative big-endian integer (strips leading zeros, preserves sign bit). */
export function derUnsignedInteger(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  let start = 0;
  while (start < raw.length - 1 && byteAt(raw, start) === 0x00) {
    start++;
  }
  const trimmed = raw.subarray(start);
  if (trimmed.length === 0) {
    return derTag(0x02, Uint8Array.of(0x00));
  }
  if ((byteAt(trimmed, 0) & 0x80) !== 0) {
    return derTag(0x02, concatBytes(Uint8Array.of(0x00), trimmed));
  }
  return derTag(0x02, trimmed);
}

export function derSmallInteger(n: number): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(n) || n < 0 || n > 0x7fffffff) {
    throw new RangeError(`tls-x509: unsupported small integer ${String(n)}`);
  }
  if (n === 0) return derTag(0x02, Uint8Array.of(0x00));
  const bytes: number[] = [];
  let v = n;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>>= 8;
  }
  return derUnsignedInteger(Uint8Array.from(bytes));
}

export function derBitString(bytes: Uint8Array, unusedBits = 0): Uint8Array<ArrayBuffer> {
  return derTag(0x03, concatBytes(Uint8Array.of(unusedBits), bytes));
}

export function derOctetString(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return derTag(0x04, bytes);
}

export function derOid(dotted: string): Uint8Array<ArrayBuffer> {
  const arcs = dotted.split(".").map((s) => Number(s));
  if (arcs.length < 2) throw new Error(`tls-x509: invalid OID "${dotted}"`);
  const first = arcs[0];
  const second = arcs[1];
  if (
    first === undefined ||
    second === undefined ||
    !Number.isInteger(first) ||
    !Number.isInteger(second)
  ) {
    throw new Error(`tls-x509: invalid OID "${dotted}"`);
  }
  const out: number[] = [first * 40 + second];
  for (let i = 2; i < arcs.length; i++) {
    const arc = arcs[i];
    if (arc === undefined || !Number.isInteger(arc) || arc < 0) {
      throw new Error(`tls-x509: invalid OID arc in "${dotted}"`);
    }
    if (arc === 0) {
      out.push(0);
      continue;
    }
    const groups: number[] = [];
    let v = arc;
    while (v > 0) {
      groups.unshift(v & 0x7f);
      v = Math.floor(v / 128);
    }
    for (let g = 0; g < groups.length; g++) {
      const val = groups[g] ?? 0;
      out.push(g < groups.length - 1 ? val | 0x80 : val);
    }
  }
  return derTag(0x06, Uint8Array.from(out));
}

export function derUtf8String(text: string): Uint8Array<ArrayBuffer> {
  return derTag(0x0c, enc.encode(text));
}

export function derIa5String(text: string): Uint8Array<ArrayBuffer> {
  return derTag(0x16, enc.encode(text));
}

export function derContextExplicit(tagNum: number, inner: Uint8Array): Uint8Array<ArrayBuffer> {
  return derTag(0xa0 | tagNum, inner);
}

export function derContextImplicitPrimitive(
  tagNum: number,
  content: Uint8Array,
): Uint8Array<ArrayBuffer> {
  return derTag(0x80 | tagNum, content);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** RFC 5280 §4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050 onward. */
export function derTime(date: Date): Uint8Array<ArrayBuffer> {
  const year = date.getUTCFullYear();
  const mm = pad2(date.getUTCMonth() + 1);
  const dd = pad2(date.getUTCDate());
  const hh = pad2(date.getUTCHours());
  const mi = pad2(date.getUTCMinutes());
  const ss = pad2(date.getUTCSeconds());
  if (year >= 1950 && year <= 2049) {
    const yy = pad2(year % 100);
    return derTag(0x17, enc.encode(`${yy}${mm}${dd}${hh}${mi}${ss}Z`));
  }
  const yyyy = String(year).padStart(4, "0");
  return derTag(0x18, enc.encode(`${yyyy}${mm}${dd}${hh}${mi}${ss}Z`));
}

/**
 * Convert WebCrypto's IEEE P1363 ECDSA signature (`r || s`, 64 bytes for P-256)
 * into ASN.1 DER `Ecdsa-Sig-Value ::= SEQUENCE { r INTEGER, s INTEGER }`,
 * required by both X.509 signatures and TLS 1.3 CertificateVerify.
 */
export function p1363ToDerSignature(p1363: Uint8Array): Uint8Array<ArrayBuffer> {
  if (p1363.length % 2 !== 0 || p1363.length === 0) {
    throw new Error(`tls-x509: invalid P1363 signature length ${String(p1363.length)}`);
  }
  const half = p1363.length / 2;
  return derSequence(
    derUnsignedInteger(p1363.subarray(0, half)),
    derUnsignedInteger(p1363.subarray(half)),
  );
}

// ---------------------------------------------------------------------------
// PEM encoding / decoding (pure Web APIs: btoa / atob)
// ---------------------------------------------------------------------------

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(byteAt(slice, j));
    }
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function derToPem(der: Uint8Array, label = "CERTIFICATE"): string {
  const b64 = bytesToBase64(der);
  const lines: string[] = [`-----BEGIN ${label}-----`];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  lines.push(`-----END ${label}-----`, "");
  return lines.join("\n");
}

export function pemToDer(pem: string, label = "CERTIFICATE"): Uint8Array<ArrayBuffer> {
  const begin = `-----BEGIN ${label}-----`;
  const end = `-----END ${label}-----`;
  const startIdx = pem.indexOf(begin);
  const endIdx = pem.indexOf(end);
  if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) {
    throw new Error(`tls-x509: missing PEM ${label} markers`);
  }
  const body = pem.slice(startIdx + begin.length, endIdx).replace(/\s+/g, "");
  return base64ToBytes(body);
}

// ---------------------------------------------------------------------------
// Minimal DER reader for extracting SubjectPublicKeyInfo's key bit-string
// ---------------------------------------------------------------------------

function readDerTlv(
  buf: Uint8Array,
  offset: number,
): { tag: number; contentStart: number; contentEnd: number; next: number } {
  const tag = byteAt(buf, offset);
  const firstLen = byteAt(buf, offset + 1);
  let len: number;
  let contentStart: number;
  if ((firstLen & 0x80) === 0) {
    len = firstLen;
    contentStart = offset + 2;
  } else {
    const numOctets = firstLen & 0x7f;
    if (numOctets === 0 || numOctets > 4) {
      throw new Error("tls-x509: unsupported DER length");
    }
    len = 0;
    for (let i = 0; i < numOctets; i++) {
      len = (len << 8) | byteAt(buf, offset + 2 + i);
    }
    contentStart = offset + 2 + numOctets;
  }
  const contentEnd = contentStart + len;
  if (contentEnd > buf.length) {
    throw new RangeError("tls-x509: truncated DER element");
  }
  return { tag, contentStart, contentEnd, next: contentEnd };
}

/** Extract the raw subjectPublicKey bytes (skipping unused-bits byte) from DER SPKI. */
function extractPublicKeyBitsFromSpki(spki: Uint8Array): Uint8Array<ArrayBuffer> {
  const outer = readDerTlv(spki, 0);
  if (outer.tag !== 0x30) throw new Error("tls-x509: SPKI must be a SEQUENCE");
  const algId = readDerTlv(spki, outer.contentStart);
  const bitStr = readDerTlv(spki, algId.next);
  if (bitStr.tag !== 0x03 || bitStr.contentEnd <= bitStr.contentStart) {
    throw new Error("tls-x509: SPKI missing BIT STRING");
  }
  // Skip the 1-byte unused-bits count (0x00 for uncompressed EC point).
  return new Uint8Array(spki.subarray(bitStr.contentStart + 1, bitStr.contentEnd));
}

/** Compute 20-byte SubjectKeyIdentifier (RFC 7093 truncated SHA-256 of public key bits). */
async function computeSkiFromSpki(spki: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const pubBits = extractPublicKeyBitsFromSpki(spki);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", toBufferSource(pubBits)));
  return new Uint8Array(hash.subarray(0, 20));
}

// ---------------------------------------------------------------------------
// X.509 v3 certificate builders (ECDSA P-256 + SHA-256)
// ---------------------------------------------------------------------------

// OID 1.2.840.10045.4.3.2 (ecdsa-with-SHA256) — RFC 5758 §3.2: MUST omit parameters.
const ECDSA_SHA256_ALG_ID = derSequence(derOid("1.2.840.10045.4.3.2"));

function buildName(org: string, commonName: string): Uint8Array<ArrayBuffer> {
  // RFC 5280 ub-common-name is 64 chars; truncate CN if longer (SAN holds the full DNS name).
  const cn = commonName.length <= 64 ? commonName : commonName.slice(0, 64);
  return derSequence(
    derSet(derSequence(derOid("2.5.4.10"), derUtf8String(org))),
    derSet(derSequence(derOid("2.5.4.3"), derUtf8String(cn))),
  );
}

function buildExtension(
  oid: string,
  critical: boolean,
  valueDer: Uint8Array,
): Uint8Array<ArrayBuffer> {
  if (critical) {
    return derSequence(derOid(oid), derBoolean(true), derOctetString(valueDer));
  }
  return derSequence(derOid(oid), derOctetString(valueDer));
}

function randomSerial(): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  // Ensure positive (MSB 0) and non-zero (set bit 0 of MSB byte) for RFC 5280 §4.1.2.2.
  buf[0] = (byteAt(buf, 0) & 0x7f) | 0x01;
  return buf;
}

async function signTbsCertificate(
  tbs: Uint8Array,
  signingKey: CryptoKey,
): Promise<Uint8Array<ArrayBuffer>> {
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, toBufferSource(tbs)),
  );
  const derSig = p1363ToDerSignature(rawSig);
  return derSequence(tbs, ECDSA_SHA256_ALG_ID, derBitString(derSig, 0));
}

export interface StoredLocalCa {
  version: 1;
  certPem: string;
  privateKeyJwk: JsonWebKey;
  createdAt: number;
  expiresAt: number;
  commonName: string;
  organization: string;
}

export interface LocalCa {
  certDer: Uint8Array<ArrayBuffer>;
  certPem: string;
  ski: Uint8Array<ArrayBuffer>;
  issuerDer: Uint8Array<ArrayBuffer>;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  stored: StoredLocalCa;
}

export interface MintedLeafCert {
  hostname: string;
  certDer: Uint8Array<ArrayBuffer>;
  certPem: string;
  privateKey: CryptoKey;
  expiresAt: number;
}

/** Generate a fresh self-signed ECDSA P-256 Root CA certificate. */
export async function generateLocalCa(
  opts: {
    commonName?: string;
    organization?: string;
    now?: Date;
    validityDays?: number;
  } = {},
): Promise<LocalCa> {
  const commonName = opts.commonName ?? DEFAULT_CA_COMMON_NAME;
  const organization = opts.organization ?? DEFAULT_CA_ORG;
  const now = opts.now ?? new Date();
  const validityDays = opts.validityDays ?? CA_VALIDITY_DAYS;

  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey));
  const privateKeyJwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
  const ski = await computeSkiFromSpki(spki);

  const notBefore = new Date(now.getTime() - CLOCK_SKEW_MS);
  const notAfter = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000);
  const subjectDer = buildName(organization, commonName);

  // BasicConstraints: CA=TRUE, pathLenConstraint=0 (prevents intermediate CAs).
  const basicConstraints = buildExtension(
    "2.5.29.19",
    true,
    derSequence(derBoolean(true), derSmallInteger(0)),
  );
  // KeyUsage: keyCertSign (bit 5 = 0x04) | cRLSign (bit 6 = 0x02) -> 0x06, 1 unused bit.
  const keyUsage = buildExtension("2.5.29.15", true, derBitString(Uint8Array.of(0x06), 1));
  const skiExt = buildExtension("2.5.29.14", false, derOctetString(ski));
  const akiExt = buildExtension(
    "2.5.29.35",
    false,
    derSequence(derContextImplicitPrimitive(0, ski)),
  );

  const tbs = derSequence(
    derContextExplicit(0, derSmallInteger(2)), // v3
    derUnsignedInteger(randomSerial()),
    ECDSA_SHA256_ALG_ID,
    subjectDer, // issuer
    derSequence(derTime(notBefore), derTime(notAfter)),
    subjectDer, // subject
    spki,
    derContextExplicit(3, derSequence(basicConstraints, keyUsage, skiExt, akiExt)),
  );

  const certDer = await signTbsCertificate(tbs, keyPair.privateKey);
  const certPem = derToPem(certDer, "CERTIFICATE");

  const stored: StoredLocalCa = {
    version: 1,
    certPem,
    privateKeyJwk,
    createdAt: now.getTime(),
    expiresAt: notAfter.getTime(),
    commonName,
    organization,
  };

  return {
    certDer,
    certPem,
    ski,
    issuerDer: subjectDer,
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    stored,
  };
}

/** Rehydrate a persisted Local CA from JSON storage. */
export async function loadLocalCaFromStored(stored: StoredLocalCa): Promise<LocalCa> {
  const certDer = pemToDer(stored.certPem, "CERTIFICATE");
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    stored.privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  );
  // Derive public key JWK by stripping `d` and `key_ops` from the private JWK.
  const pubJwk: JsonWebKey = {
    kty: stored.privateKeyJwk.kty,
    crv: stored.privateKeyJwk.crv,
    x: stored.privateKeyJwk.x,
    y: stored.privateKeyJwk.y,
    ext: true,
  };
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    pubJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", publicKey));
  const ski = await computeSkiFromSpki(spki);
  const issuerDer = buildName(
    stored.organization || DEFAULT_CA_ORG,
    stored.commonName || DEFAULT_CA_COMMON_NAME,
  );
  return {
    certDer,
    certPem: stored.certPem,
    ski,
    issuerDer,
    privateKey,
    publicKey,
    stored,
  };
}

/**
 * Mint an X.509 v3 leaf certificate signed by `ca` for a validated hostname
 * under `allowedZones` (default `["yore.internal"]`).
 */
export async function mintLeafCertificate(
  ca: LocalCa,
  hostname: string,
  opts: {
    allowedZones?: readonly string[];
    now?: Date;
    validityDays?: number;
  } = {},
): Promise<MintedLeafCert> {
  const allowedZones = opts.allowedZones ?? DEFAULT_TLS_ZONES;
  const normalized = normalizeTlsHostname(hostname);
  if (!isAllowedTlsHostname(normalized, allowedZones)) {
    throw new Error(`tls-x509: refusing to mint certificate for disallowed hostname "${hostname}"`);
  }

  const now = opts.now ?? new Date();
  const validityDays = opts.validityDays ?? LEAF_VALIDITY_DAYS;

  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey));
  const leafSki = await computeSkiFromSpki(spki);

  const notBefore = new Date(now.getTime() - CLOCK_SKEW_MS);
  const notAfter = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000);
  const subjectDer = buildName(ca.stored.organization || DEFAULT_CA_ORG, normalized);

  // BasicConstraints: CA=FALSE (empty SEQUENCE per DER default omission).
  const basicConstraints = buildExtension("2.5.29.19", true, derSequence());
  // KeyUsage: digitalSignature (bit 0 = 0x80, 7 unused bits).
  const keyUsage = buildExtension("2.5.29.15", true, derBitString(Uint8Array.of(0x80), 7));
  // ExtendedKeyUsage: id-kp-serverAuth (1.3.6.1.5.5.7.3.1).
  const extKeyUsage = buildExtension("2.5.29.37", false, derSequence(derOid("1.3.6.1.5.5.7.3.1")));
  // SubjectAlternativeName: dNSName [2] IMPLICIT IA5String.
  const san = buildExtension(
    "2.5.29.17",
    false,
    derSequence(derContextImplicitPrimitive(2, enc.encode(normalized))),
  );
  const skiExt = buildExtension("2.5.29.14", false, derOctetString(leafSki));
  const akiExt = buildExtension(
    "2.5.29.35",
    false,
    derSequence(derContextImplicitPrimitive(0, ca.ski)),
  );

  const tbs = derSequence(
    derContextExplicit(0, derSmallInteger(2)), // v3
    derUnsignedInteger(randomSerial()),
    ECDSA_SHA256_ALG_ID,
    ca.issuerDer,
    derSequence(derTime(notBefore), derTime(notAfter)),
    subjectDer,
    spki,
    derContextExplicit(
      3,
      derSequence(basicConstraints, keyUsage, extKeyUsage, san, skiExt, akiExt),
    ),
  );

  const certDer = await signTbsCertificate(tbs, ca.privateKey);
  const certPem = derToPem(certDer, "CERTIFICATE");

  return {
    hostname: normalized,
    certDer,
    certPem,
    privateKey: keyPair.privateKey,
    expiresAt: notAfter.getTime(),
  };
}
