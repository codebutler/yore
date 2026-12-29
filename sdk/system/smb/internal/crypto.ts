// SMB & NTLM cryptographic primitives:
// - SHA-256 & HMAC-SHA256 (FIPS 180-4 / RFC 2104) via Web Crypto (`crypto.subtle`)
// - AES-128-CMAC (RFC 4493, for SMB 3.x signing) over Web Crypto `AES-CBC`
// - SP800-108 Counter Mode KDF ([MS-SMB2] §3.1.4.2) over Web Crypto `HMAC-SHA256`
// - MD5 & HMAC-MD5 (RFC 1321 / RFC 2104) via vendored `@noble/hashes`
// - MD4 (RFC 1320, excluded by Web Crypto & @noble/hashes; required for NTLM NT hash)
// - RC4 ([MS-NLMP] §6, excluded by Web Crypto & @noble/ciphers; 22-line KSA/PRGA)
// - NTLMv2 NTOWFv2 / LMOWFv2 / ComputeResponse ([MS-NLMP] §3.3.2)
//
// Runs identically in a module Worker and headless in bun test.

import {
  hmac as nobleHmac,
  md5 as nobleMd5,
} from "../../../../vendor/noble-hashes/noble-hashes.mjs";
import { concatBytes, encodeUtf16Le, u8, u32 } from "./types.ts";

const ZERO_BLOCK_16 = new Uint8Array(16);

function rotl32(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

// ── MD4 (RFC 1320) ─────────────────────────────────────────────────────────
// Excluded from both Web Crypto and @noble/hashes; required by [MS-NLMP] §3.3.2.

/**
 * RFC 1320 Section 3: MD4 Message-Digest Algorithm.
 * Used by [MS-NLMP] §3.3.1 / §3.3.2: `MD4(UNICODE(Passwd))`.
 */
export function md4(input: Uint8Array): Uint8Array {
  // RFC 1320 §3.1 Step 1. Append Padding Bits:
  // "A single "1" bit is appended to the message, and then "0" bits are
  // appended so that the length in bits of the padded message becomes
  // congruent to 448, modulo 512."
  const bitLen = BigInt(input.length) * 8n;
  const padLen = (56 - ((input.length + 1) % 64) + 64) % 64;
  const padded = new Uint8Array(input.length + 1 + padLen + 8);
  padded.set(input, 0);
  padded[input.length] = 0x80;

  // RFC 1320 §3.2 Step 2. Append Length:
  // "A 64-bit representation of b (the length of the message before the
  // padding bits were added) is appended to the result of the previous step.
  // ... These bits are appended as two 32-bit words and appended low-order
  // word first in accordance with the previous conventions."
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Number(bitLen & 0xffffffffn), true);
  dv.setUint32(padded.length - 4, Number((bitLen >> 32n) & 0xffffffffn), true);

  // RFC 1320 §3.3 Step 3. Initialize MD Buffer:
  // "word A: 01 23 45 67 / word B: 89 ab cd ef / word C: fe dc ba 98 / word D: 76 54 32 10"
  let A = 0x67452301;
  let B = 0xefcdab89;
  let C = 0x98badcfe;
  let D = 0x10325476;

  const X = new Uint32Array(16);
  const f = (x: number, y: number, z: number) => ((x & y) | (~x & z)) >>> 0;
  const g = (x: number, y: number, z: number) => ((x & y) | (x & z) | (y & z)) >>> 0;
  const h = (x: number, y: number, z: number) => (x ^ y ^ z) >>> 0;

  const r1: readonly (readonly [number, number])[] = [
    [0, 3],
    [1, 7],
    [2, 11],
    [3, 19],
    [4, 3],
    [5, 7],
    [6, 11],
    [7, 19],
    [8, 3],
    [9, 7],
    [10, 11],
    [11, 19],
    [12, 3],
    [13, 7],
    [14, 11],
    [15, 19],
  ];
  const r2: readonly (readonly [number, number])[] = [
    [0, 3],
    [4, 5],
    [8, 9],
    [12, 13],
    [1, 3],
    [5, 5],
    [9, 9],
    [13, 13],
    [2, 3],
    [6, 5],
    [10, 9],
    [14, 13],
    [3, 3],
    [7, 5],
    [11, 9],
    [15, 13],
  ];
  const r3: readonly (readonly [number, number])[] = [
    [0, 3],
    [8, 9],
    [4, 11],
    [12, 15],
    [2, 3],
    [10, 9],
    [6, 11],
    [14, 15],
    [1, 3],
    [9, 9],
    [5, 11],
    [13, 15],
    [3, 3],
    [11, 9],
    [7, 11],
    [15, 15],
  ];

  // RFC 1320 §3.4 Step 4. Process Message in 16-Word Blocks.
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) X[i] = dv.getUint32(off + i * 4, true);

    const AA = A;
    const BB = B;
    const CC = C;
    const DD = D;

    // Round 1: [abcd k s] -> a = (a + F(b,c,d) + X[k]) <<< s
    for (let i = 0; i < 16; i += 4) {
      const e0 = r1[i] ?? [0, 0];
      const e1 = r1[i + 1] ?? [0, 0];
      const e2 = r1[i + 2] ?? [0, 0];
      const e3 = r1[i + 3] ?? [0, 0];
      A = rotl32((A + f(B, C, D) + u32(X, e0[0])) >>> 0, e0[1]);
      D = rotl32((D + f(A, B, C) + u32(X, e1[0])) >>> 0, e1[1]);
      C = rotl32((C + f(D, A, B) + u32(X, e2[0])) >>> 0, e2[1]);
      B = rotl32((B + f(C, D, A) + u32(X, e3[0])) >>> 0, e3[1]);
    }

    // Round 2: [abcd k s] -> a = (a + G(b,c,d) + X[k] + 5A827999) <<< s
    for (let i = 0; i < 16; i += 4) {
      const e0 = r2[i] ?? [0, 0];
      const e1 = r2[i + 1] ?? [0, 0];
      const e2 = r2[i + 2] ?? [0, 0];
      const e3 = r2[i + 3] ?? [0, 0];
      A = rotl32((A + g(B, C, D) + u32(X, e0[0]) + 0x5a827999) >>> 0, e0[1]);
      D = rotl32((D + g(A, B, C) + u32(X, e1[0]) + 0x5a827999) >>> 0, e1[1]);
      C = rotl32((C + g(D, A, B) + u32(X, e2[0]) + 0x5a827999) >>> 0, e2[1]);
      B = rotl32((B + g(C, D, A) + u32(X, e3[0]) + 0x5a827999) >>> 0, e3[1]);
    }

    // Round 3: [abcd k s] -> a = (a + H(b,c,d) + X[k] + 6ED9EBA1) <<< s
    for (let i = 0; i < 16; i += 4) {
      const e0 = r3[i] ?? [0, 0];
      const e1 = r3[i + 1] ?? [0, 0];
      const e2 = r3[i + 2] ?? [0, 0];
      const e3 = r3[i + 3] ?? [0, 0];
      A = rotl32((A + h(B, C, D) + u32(X, e0[0]) + 0x6ed9eba1) >>> 0, e0[1]);
      D = rotl32((D + h(A, B, C) + u32(X, e1[0]) + 0x6ed9eba1) >>> 0, e1[1]);
      C = rotl32((C + h(D, A, B) + u32(X, e2[0]) + 0x6ed9eba1) >>> 0, e2[1]);
      B = rotl32((B + h(C, D, A) + u32(X, e3[0]) + 0x6ed9eba1) >>> 0, e3[1]);
    }

    A = (A + AA) >>> 0;
    B = (B + BB) >>> 0;
    C = (C + CC) >>> 0;
    D = (D + DD) >>> 0;
  }

  // RFC 1320 §3.5 Step 5. Output: low-order byte of A to high-order byte of D.
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, A, true);
  ov.setUint32(4, B, true);
  ov.setUint32(8, C, true);
  ov.setUint32(12, D, true);
  return out;
}

// ── MD5 (RFC 1321) & HMAC-MD5 (RFC 2104) via @noble/hashes ─────────────────

/** RFC 1321 Section 3: MD5 Message-Digest Algorithm (via vendored @noble/hashes). */
export function md5(input: Uint8Array): Uint8Array {
  return nobleMd5(input);
}

/** RFC 2104 HMAC-MD5, used throughout [MS-NLMP] §3.3.2 and §3.4 (via vendored @noble/hashes). */
export function hmacMd5(key: Uint8Array, message: Uint8Array): Uint8Array {
  return nobleHmac(nobleMd5, key, message);
}

// ── RC4 ([MS-NLMP] §6 RC4K) ────────────────────────────────────────────────

/**
 * [MS-NLMP] Section 6:
 * "RC4K(K, D): Indicates the encryption of data item D with the key K using
 * the RC4 algorithm."
 */
export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + u8(S, i) + u8(key, i % key.length)) & 0xff;
    const tmp = u8(S, i);
    S[i] = u8(S, j);
    S[j] = tmp;
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + u8(S, i)) & 0xff;
    const tmp = u8(S, i);
    S[i] = u8(S, j);
    S[j] = tmp;
    out[k] = u8(data, k) ^ u8(S, (u8(S, i) + u8(S, j)) & 0xff);
  }
  return out;
}

// ── NTLMv2 One-Way Functions & Response ([MS-NLMP] §3.3.2) ─────────────────

/**
 * [MS-NLMP] Section 3.3.2 NTLM v2 Authentication:
 *
 *   Define NTOWFv2(Passwd, User, UserDom) as HMAC_MD5(
 *     MD4(UNICODE(Passwd)), UNICODE(ConcatenationOf( Uppercase(User),
 *     UserDom ) ) )
 *   EndDefine
 */
export function ntowfv2(password: string, user: string, userDomain: string): Uint8Array {
  const ntHash = md4(encodeUtf16Le(password));
  const identity = encodeUtf16Le(user.toUpperCase() + userDomain);
  return hmacMd5(ntHash, identity);
}

/**
 * [MS-NLMP] Section 3.3.2 NTLM v2 Authentication:
 *
 *   Define LMOWFv2(Passwd, User, UserDom) as NTOWFv2(Passwd, User,
 *   UserDom)
 *   EndDefine
 */
export function lmowfv2(password: string, user: string, userDomain: string): Uint8Array {
  return ntowfv2(password, user, userDomain);
}

export interface Ntlmv2ResponseResult {
  readonly ntChallengeResponse: Uint8Array;
  readonly lmChallengeResponse: Uint8Array;
  readonly sessionBaseKey: Uint8Array;
  readonly ntProofStr: Uint8Array;
}

/**
 * [MS-NLMP] Section 3.3.2 NTLM v2 Authentication:
 *
 *   Define ComputeResponse(NegFlg, ResponseKeyNT, ResponseKeyLM,
 *     CHALLENGE_MESSAGE.ServerChallenge, ClientChallenge, Time, ServerName)
 *   As
 *   If (User is set to "" && Passwd is set to "")
 *     -- Special case for anonymous authentication
 *     Set NtChallengeResponseLen to 0
 *     Set NtChallengeResponseMaxLen to 0
 *     Set NtChallengeResponseBufferOffset to 0
 *     Set LmChallengeResponse to Z(1)
 *   Else
 *     Set temp to ConcatenationOf(Responserversion, HiResponserversion,
 *       Z(6), Time, ClientChallenge, Z(4), ServerName, Z(4))
 *     Set NTProofStr to HMAC_MD5(ResponseKeyNT,
 *       ConcatenationOf(CHALLENGE_MESSAGE.ServerChallenge, temp))
 *     Set NtChallengeResponse to ConcatenationOf(NTProofStr, temp)
 *     Set LmChallengeResponse to ConcatenationOf(HMAC_MD5(ResponseKeyLM,
 *       ConcatenationOf(CHALLENGE_MESSAGE.ServerChallenge, ClientChallenge)),
 *       ClientChallenge )
 *   EndIf
 *   Set SessionBaseKey to HMAC_MD5(ResponseKeyNT, NTProofStr)
 *   EndDefine
 */
export function computeNtlmv2Response(params: {
  readonly user: string;
  readonly password: string;
  readonly userDomain: string;
  readonly serverChallenge: Uint8Array;
  readonly clientChallenge: Uint8Array;
  readonly time: bigint;
  /** AvPairs bytes from CHALLENGE_MESSAGE.TargetInfo (including MsvAvEOL). */
  readonly serverName: Uint8Array;
}): Ntlmv2ResponseResult {
  // "If (User is set to "" && Passwd is set to "")"
  // "-- Special case for anonymous authentication"
  if (params.user === "" && params.password === "") {
    return {
      ntChallengeResponse: new Uint8Array(0),
      lmChallengeResponse: new Uint8Array(1), // Z(1)
      sessionBaseKey: new Uint8Array(16),
      ntProofStr: new Uint8Array(0),
    };
  }

  // "Set ResponseKeyNT to NTOWFv2(Passwd, User, UserDom)"
  // "Set ResponseKeyLM to LMOWFv2(Passwd, User, UserDom)"
  const responseKeyNt = ntowfv2(params.password, params.user, params.userDomain);
  const responseKeyLm = responseKeyNt;

  // "Set temp to ConcatenationOf(Responserversion, HiResponserversion,
  //  Z(6), Time, ClientChallenge, Z(4), ServerName, Z(4))"
  // Responserversion = 1, HiResponserversion = 1 ([MS-NLMP] §3.3.2)
  const temp = new Uint8Array(1 + 1 + 6 + 8 + 8 + 4 + params.serverName.length + 4);
  temp[0] = 1; // Responserversion
  temp[1] = 1; // HiResponserversion
  const dv = new DataView(temp.buffer);
  dv.setBigUint64(8, params.time, true);
  temp.set(params.clientChallenge.subarray(0, 8), 16);
  temp.set(params.serverName, 28);

  // "Set NTProofStr to HMAC_MD5(ResponseKeyNT,
  //  ConcatenationOf(CHALLENGE_MESSAGE.ServerChallenge, temp))"
  const ntProofStr = hmacMd5(
    responseKeyNt,
    concatBytes(params.serverChallenge.subarray(0, 8), temp),
  );

  // "Set NtChallengeResponse to ConcatenationOf(NTProofStr, temp)"
  const ntChallengeResponse = concatBytes(ntProofStr, temp);

  // "Set LmChallengeResponse to ConcatenationOf(HMAC_MD5(ResponseKeyLM,
  //  ConcatenationOf(CHALLENGE_MESSAGE.ServerChallenge, ClientChallenge)),
  //  ClientChallenge )"
  const lmProof = hmacMd5(
    responseKeyLm,
    concatBytes(params.serverChallenge.subarray(0, 8), params.clientChallenge.subarray(0, 8)),
  );
  const lmChallengeResponse = concatBytes(lmProof, params.clientChallenge.subarray(0, 8));

  // "Set SessionBaseKey to HMAC_MD5(ResponseKeyNT, NTProofStr)"
  const sessionBaseKey = hmacMd5(responseKeyNt, ntProofStr);

  return { ntChallengeResponse, lmChallengeResponse, sessionBaseKey, ntProofStr };
}

// ── SHA-256 & HMAC-SHA256 (FIPS 180-4 / RFC 2104) via Web Crypto ───────────

/** FIPS 180-4 SHA-256 (via Web Crypto `crypto.subtle`). */
export async function sha256(input: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBufferView(input));
  return new Uint8Array(digest);
}

/**
 * [MS-SMB2] Section 3.1.4.1 step 3 & Section 3.1.4.2:
 * HMAC-SHA256 as specified in [FIPS180-4] and [RFC2104] (via Web Crypto `crypto.subtle`).
 */
export async function hmacSha256(key: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  // Web Crypto rejects empty HMAC keys; per RFC 2104 an empty key pads to B zero bytes.
  const rawKey = key.length === 0 ? new Uint8Array(64) : toArrayBufferView(key);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, toArrayBufferView(message));
  return new Uint8Array(sig);
}

// ── AES-128-CMAC (RFC 4493) via Web Crypto `AES-CBC` ───────────────────────

function cmacShiftLeft(block: Uint8Array): Uint8Array {
  const out = new Uint8Array(16);
  let carry = 0;
  for (let i = 15; i >= 0; i--) {
    const b = u8(block, i);
    out[i] = ((b << 1) | carry) & 0xff;
    carry = (b & 0x80) !== 0 ? 1 : 0;
  }
  if ((u8(block, 0) & 0x80) !== 0) out[15] = u8(out, 15) ^ 0x87;
  return out;
}

/**
 * RFC 4493 Section 2.4: AES-128-CMAC built over Web Crypto `AES-CBC`.
 * Used by [MS-SMB2] §3.1.4.1 step 2:
 * "Otherwise, the sender MUST use AES-128-CMAC as specified in [RFC4493] to
 * generate the signature."
 *
 * Web Crypto does not expose AES-CMAC directly, but CMAC is CBC-MAC with a
 * subkey-XOR'd final block (`K1`/`K2`):
 * - `L = AES-128(K, 0^128)` is the first block of `AES-CBC(K, IV=0, 0^128)`.
 * - The CMAC tag is the `n`-th ciphertext block of `AES-CBC(K, IV=0, M_1..M_{n-1} || M_last')`
 *   (immediately before Web Crypto's trailing PKCS#7 padding block).
 */
export async function aes128Cmac(key: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    toArrayBufferView(key.subarray(0, 16)),
    { name: "AES-CBC" },
    false,
    ["encrypt"],
  );

  // Step 1: Generate Subkey K1, K2 from L = AES-128(K, 0^128)
  const lBuf = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: ZERO_BLOCK_16 },
    cryptoKey,
    ZERO_BLOCK_16,
  );
  const L = new Uint8Array(lBuf, 0, 16);
  const K1 = cmacShiftLeft(L);
  const K2 = cmacShiftLeft(K1);

  const n = message.length === 0 ? 1 : Math.ceil(message.length / 16);
  const lastComplete = message.length > 0 && message.length % 16 === 0;
  const lastOff = (n - 1) * 16;

  const cbcInput = new Uint8Array(n * 16);
  if (lastOff > 0) cbcInput.set(message.subarray(0, lastOff), 0);

  if (lastComplete) {
    for (let i = 0; i < 16; i++) cbcInput[lastOff + i] = u8(message, lastOff + i) ^ u8(K1, i);
  } else {
    const rem = message.length - lastOff;
    cbcInput.set(message.subarray(lastOff, lastOff + rem), lastOff);
    cbcInput[lastOff + rem] = 0x80;
    for (let i = 0; i < 16; i++) cbcInput[lastOff + i] = u8(cbcInput, lastOff + i) ^ u8(K2, i);
  }

  const ct = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: ZERO_BLOCK_16 },
    cryptoKey,
    cbcInput,
  );
  return new Uint8Array(ct, lastOff, 16).slice();
}

/**
 * [MS-SMB2] Section 3.1.4.2 Generating Cryptographic Keys:
 *
 * "The cryptographic keys MUST be generated using the KDF algorithm in Counter
 * Mode, as specified in [SP800-108] section 5.1, with the following values:
 *   - 'r' value initialized to 32.
 *   - If Connection.CipherId is AES-128-CCM or AES-128-GCM, 'L' value is
 *     initialized to 128. ...
 *   - The PRF used in the key derivation MUST be HMAC-SHA256."
 *
 * K(i) = PRF(KI, [i]_2 || Label || 0x00 || Context || [L]_2)
 */
export async function sp800108Kdf(
  key: Uint8Array,
  label: Uint8Array,
  context: Uint8Array,
  outputBits: number,
): Promise<Uint8Array> {
  const outBytes = outputBits >>> 3;
  const out = new Uint8Array(outBytes);
  let pos = 0;
  for (let counter = 1; pos < outBytes; counter++) {
    const input = new Uint8Array(4 + label.length + 1 + context.length + 4);
    const dv = new DataView(input.buffer);
    dv.setUint32(0, counter, false); // [i]_2 (r = 32 bits, big-endian)
    input.set(label, 4);
    input[4 + label.length] = 0x00;
    input.set(context, 4 + label.length + 1);
    dv.setUint32(input.length - 4, outputBits, false); // [L]_2 (32 bits, big-endian)
    const digest = await hmacSha256(key, input);
    const take = Math.min(digest.length, outBytes - pos);
    out.set(digest.subarray(0, take), pos);
    pos += take;
  }
  return out;
}

/**
 * [MS-SMB2] Section 3.1.4.1 Signing An Outgoing Message:
 *
 * "1. The sender MUST zero out the 16-byte signature field in the SMB2 Header
 *     of the message to be sent prior to generating the signature.
 *  2. If Connection.Dialect belongs to the SMB 3.x dialect family
 *     ... Otherwise, the sender MUST use AES-128-CMAC as specified in [RFC4493]
 *     to generate the signature.
 *     A 16-byte hash MUST be computed over the entire message, beginning with
 *     the SMB2 Header from step 1, and using the key provided.
 *  3. If Connection.Dialect is '2.0.2' or '2.1', the sender MUST compute a
 *     32-byte hash using HMAC-SHA256 over the entire message, beginning with
 *     the SMB2 Header from step 1, and using the key provided. ... The first
 *     16 bytes (the high-order portion) of the hash MUST be copied (beginning
 *     with the first, most significant, byte) into the 16-byte signature field
 *     of the SMB2 Header."
 */
export async function computeSmb2Signature(
  dialect: number,
  signingKey: Uint8Array,
  message: Uint8Array,
): Promise<Uint8Array> {
  // Step 1: zero out the 16-byte signature field (bytes 48..63 of SMB2 Header)
  // (A copy even of a Node Buffer, whose own slice() is a view.)
  const copy = new Uint8Array(message);
  copy.fill(0, 48, 64);
  // Step 2: SMB 3.x uses AES-128-CMAC
  if (dialect >= 0x0300) {
    return await aes128Cmac(signingKey.subarray(0, 16), copy);
  }
  // Step 3: SMB 2.0.2 / 2.1 uses first 16 bytes of HMAC-SHA256
  return (await hmacSha256(signingKey, copy)).subarray(0, 16);
}
