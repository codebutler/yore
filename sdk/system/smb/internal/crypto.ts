// Pure TypeScript SMB & NTLM cryptographic primitives:
// - MD4 (RFC 1320) & MD5 (RFC 1321) + HMAC-MD5 (RFC 2104)
// - NTLMv2 NTOWFv2 / LMOWFv2 / ComputeResponse ([MS-NLMP] §3.3.2)
// - RC4 ([MS-NLMP] §6, for NTLMSSP EncryptedRandomSessionKey)
// - SHA-256 & HMAC-SHA256 (FIPS 180-4 / RFC 2104, for SMB2 signing & SMB3 KDF)
// - AES-128 & AES-128-CMAC (RFC 4493, for SMB3 signing)
// - SP800-108 Counter Mode KDF ([MS-SMB2] §3.1.4.2)
//
// Pure, synchronous, zero external dependencies — runs identically in a module
// Worker and headless in bun test.

import { concatBytes, encodeUtf16Le, u8, u32 } from "./types.ts";

function rotl32(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

// ── MD4 (RFC 1320) ─────────────────────────────────────────────────────────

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

// ── MD5 (RFC 1321) & HMAC-MD5 (RFC 2104) ───────────────────────────────────

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
] as const;

const MD5_K = Uint32Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000),
);

/** RFC 1321 Section 3: MD5 Message-Digest Algorithm. */
export function md5(input: Uint8Array): Uint8Array {
  const bitLen = BigInt(input.length) * 8n;
  const padLen = (56 - ((input.length + 1) % 64) + 64) % 64;
  const padded = new Uint8Array(input.length + 1 + padLen + 8);
  padded.set(input, 0);
  padded[input.length] = 0x80;

  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Number(bitLen & 0xffffffffn), true);
  dv.setUint32(padded.length - 4, Number((bitLen >> 32n) & 0xffffffffn), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = ((B & C) | (~B & D)) >>> 0;
        g = i;
      } else if (i < 32) {
        F = ((D & B) | (~D & C)) >>> 0;
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = (B ^ C ^ D) >>> 0;
        g = (3 * i + 5) % 16;
      } else {
        F = (C ^ (B | ~D)) >>> 0;
        g = (7 * i) % 16;
      }
      const nextF = (F + A + u32(MD5_K, i) + u32(M, g)) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rotl32(nextF, u8(MD5_S, i))) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true);
  ov.setUint32(4, b0, true);
  ov.setUint32(8, c0, true);
  ov.setUint32(12, d0, true);
  return out;
}

/** RFC 2104 Section 2: HMAC(K, text) = H((K' XOR opad) || H((K' XOR ipad) || text)). */
function hmac(
  hashFn: (data: Uint8Array) => Uint8Array,
  blockSize: number,
  key: Uint8Array,
  message: Uint8Array,
): Uint8Array {
  let k = key.length > blockSize ? hashFn(key) : key;
  if (k.length < blockSize) {
    const padded = new Uint8Array(blockSize);
    padded.set(k, 0);
    k = padded;
  }
  const ipad = new Uint8Array(blockSize);
  const opad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    const b = u8(k, i);
    ipad[i] = b ^ 0x36;
    opad[i] = b ^ 0x5c;
  }
  return hashFn(concatBytes(opad, hashFn(concatBytes(ipad, message))));
}

/** RFC 2104 HMAC-MD5, used throughout [MS-NLMP] §3.3.2 and §3.4. */
export function hmacMd5(key: Uint8Array, message: Uint8Array): Uint8Array {
  return hmac(md5, 64, key, message);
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

// ── SHA-256 & HMAC-SHA256 (FIPS 180-4 / RFC 2104) ──────────────────────────

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** FIPS 180-4 SHA-256. */
export function sha256(input: Uint8Array): Uint8Array {
  const bitLen = BigInt(input.length) * 8n;
  const padLen = (56 - ((input.length + 1) % 64) + 64) % 64;
  const padded = new Uint8Array(input.length + 1 + padLen + 8);
  padded.set(input, 0);
  padded[input.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Number((bitLen >> 32n) & 0xffffffffn), false);
  dv.setUint32(padded.length - 4, Number(bitLen & 0xffffffffn), false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const w15 = u32(w, i - 15);
      const w2 = u32(w, i - 2);
      const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
      w[i] = (u32(w, i - 16) + s0 + u32(w, i - 7) + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + u32(SHA256_K, i) + u32(w, i)) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, h0, false);
  ov.setUint32(4, h1, false);
  ov.setUint32(8, h2, false);
  ov.setUint32(12, h3, false);
  ov.setUint32(16, h4, false);
  ov.setUint32(20, h5, false);
  ov.setUint32(24, h6, false);
  ov.setUint32(28, h7, false);
  return out;
}

/**
 * [MS-SMB2] Section 3.1.4.1 step 3 & Section 3.1.4.2:
 * HMAC-SHA256 as specified in [FIPS180-4] and [RFC2104].
 */
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  return hmac(sha256, 64, key, message);
}

// ── AES-128 & AES-128-CMAC (RFC 4493) for SMB 3.x signing ──────────────────

const AES_SBOX = Uint8Array.from([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36] as const;

function xtime(a: number): number {
  return ((a << 1) ^ ((a & 0x80) !== 0 ? 0x1b : 0)) & 0xff;
}

function aes128ExpandKey(key: Uint8Array): Uint8Array {
  const rk = new Uint8Array(176);
  rk.set(key.subarray(0, 16), 0);
  for (let i = 16; i < 176; i += 4) {
    let t0 = u8(rk, i - 4);
    let t1 = u8(rk, i - 3);
    let t2 = u8(rk, i - 2);
    let t3 = u8(rk, i - 1);
    if (i % 16 === 0) {
      const r = u8(AES_RCON, i / 16 - 1);
      const s0 = u8(AES_SBOX, t1) ^ r;
      const s1 = u8(AES_SBOX, t2);
      const s2 = u8(AES_SBOX, t3);
      const s3 = u8(AES_SBOX, t0);
      t0 = s0;
      t1 = s1;
      t2 = s2;
      t3 = s3;
    }
    rk[i] = u8(rk, i - 16) ^ t0;
    rk[i + 1] = u8(rk, i - 15) ^ t1;
    rk[i + 2] = u8(rk, i - 14) ^ t2;
    rk[i + 3] = u8(rk, i - 13) ^ t3;
  }
  return rk;
}

function aes128EncryptBlock(rk: Uint8Array, block: Uint8Array): Uint8Array {
  const s = new Uint8Array(block.subarray(0, 16));
  for (let i = 0; i < 16; i++) s[i] = u8(s, i) ^ u8(rk, i);
  for (let round = 1; round <= 10; round++) {
    for (let i = 0; i < 16; i++) s[i] = u8(AES_SBOX, u8(s, i));
    // ShiftRows
    let tmp = u8(s, 1);
    s[1] = u8(s, 5);
    s[5] = u8(s, 9);
    s[9] = u8(s, 13);
    s[13] = tmp;
    tmp = u8(s, 2);
    s[2] = u8(s, 10);
    s[10] = tmp;
    tmp = u8(s, 6);
    s[6] = u8(s, 14);
    s[14] = tmp;
    tmp = u8(s, 15);
    s[15] = u8(s, 11);
    s[11] = u8(s, 7);
    s[7] = u8(s, 3);
    s[3] = tmp;
    // MixColumns (rounds 1..9)
    if (round < 10) {
      for (let c = 0; c < 16; c += 4) {
        const a0 = u8(s, c);
        const a1 = u8(s, c + 1);
        const a2 = u8(s, c + 2);
        const a3 = u8(s, c + 3);
        const t = a0 ^ a1 ^ a2 ^ a3;
        s[c] = a0 ^ t ^ xtime(a0 ^ a1);
        s[c + 1] = a1 ^ t ^ xtime(a1 ^ a2);
        s[c + 2] = a2 ^ t ^ xtime(a2 ^ a3);
        s[c + 3] = a3 ^ t ^ xtime(a3 ^ a0);
      }
    }
    const base = round * 16;
    for (let i = 0; i < 16; i++) s[i] = u8(s, i) ^ u8(rk, base + i);
  }
  return s;
}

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
 * RFC 4493 Section 2.4: AES-128-CMAC.
 * Used by [MS-SMB2] §3.1.4.1 step 2:
 * "Otherwise, the sender MUST use AES-128-CMAC as specified in [RFC4493] to
 * generate the signature."
 */
export function aes128Cmac(key: Uint8Array, message: Uint8Array): Uint8Array {
  const rk = aes128ExpandKey(key);
  // Step 1: Generate Subkey K1, K2 from L = AES-128(K, 0^128)
  const L = aes128EncryptBlock(rk, new Uint8Array(16));
  const K1 = cmacShiftLeft(L);
  const K2 = cmacShiftLeft(K1);

  const n = message.length === 0 ? 1 : Math.ceil(message.length / 16);
  const lastComplete = message.length > 0 && message.length % 16 === 0;

  const mLast = new Uint8Array(16);
  const lastOff = (n - 1) * 16;
  if (lastComplete) {
    for (let i = 0; i < 16; i++) mLast[i] = u8(message, lastOff + i) ^ u8(K1, i);
  } else {
    const rem = message.length - lastOff;
    mLast.set(message.subarray(lastOff, lastOff + rem), 0);
    mLast[rem] = 0x80;
    for (let i = 0; i < 16; i++) mLast[i] = u8(mLast, i) ^ u8(K2, i);
  }

  let X: Uint8Array = new Uint8Array(16);
  const Y = new Uint8Array(16);
  for (let block = 0; block < n - 1; block++) {
    const off = block * 16;
    for (let i = 0; i < 16; i++) Y[i] = u8(X, i) ^ u8(message, off + i);
    X = aes128EncryptBlock(rk, Y);
  }
  for (let i = 0; i < 16; i++) Y[i] = u8(X, i) ^ u8(mLast, i);
  return aes128EncryptBlock(rk, Y);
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
export function sp800108Kdf(
  key: Uint8Array,
  label: Uint8Array,
  context: Uint8Array,
  outputBits: number,
): Uint8Array {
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
    const digest = hmacSha256(key, input);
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
export function computeSmb2Signature(
  dialect: number,
  signingKey: Uint8Array,
  message: Uint8Array,
): Uint8Array {
  // Step 1: zero out the 16-byte signature field (bytes 48..63 of SMB2 Header)
  const copy = message.slice();
  copy.fill(0, 48, 64);
  // Step 2: SMB 3.x uses AES-128-CMAC
  if (dialect >= 0x0300) {
    return aes128Cmac(signingKey.subarray(0, 16), copy);
  }
  // Step 3: SMB 2.0.2 / 2.1 uses first 16 bytes of HMAC-SHA256
  return hmacSha256(signingKey, copy).subarray(0, 16);
}
