// Official test-vector verification for sdk/system/smb/internal/crypto.ts:
// - RFC 1320 (MD4), RFC 1321 (MD5), RFC 4493 §4 (AES-128-CMAC)
// - [MS-NLMP] §4.2.2 & §4.2.4 NTLMv2 official test vectors
// - [MS-SMB2] §3.1.4.1 / §3.1.4.2 signing & KDF

import { describe, expect, test } from "bun:test";
import {
  aes128Cmac,
  computeNtlmv2Response,
  computeSmb2Signature,
  hmacMd5,
  hmacSha256,
  md4,
  md5,
  ntowfv2,
  rc4,
  sha256,
  sp800108Kdf,
} from "./crypto.ts";
import { encodeUtf16Le } from "./types.ts";

const enc = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

describe("SMB/NTLM crypto primitives", () => {
  test("MD4 matches RFC 1320 and [MS-NLMP] §4.2.2.1.2 NTOWFv1('Password')", () => {
    expect(hex(md4(new Uint8Array(0)))).toBe("31d6cfe0d16ae931b73c59d7e0c089c0");
    expect(hex(md4(enc.encode("abc")))).toBe("a448017aaf21d8525fc10ae87aa6729d");
    // [MS-NLMP] §4.2.2.1.2: NTOWFv1("Password", "User", "Domain")
    expect(hex(md4(encodeUtf16Le("Password")))).toBe("a4f49c406510bdcab6824ee7c30fd852");
  });

  test("MD5 and HMAC-MD5 match RFC 1321 / RFC 2202", () => {
    expect(hex(md5(new Uint8Array(0)))).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(hex(md5(enc.encode("abc")))).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(hex(hmacMd5(enc.encode("Jefe"), enc.encode("what do ya want for nothing?")))).toBe(
      "750c783e6ab0b503eaa86e310a5db738",
    );
  });

  test("[MS-NLMP] §4.2.4 NTLMv2 official test vectors", () => {
    // [MS-NLMP] §4.2.4.1.1: NTOWFv2("Password", "User", "Domain")
    expect(hex(ntowfv2("Password", "User", "Domain"))).toBe("0c868a403bfd7a93a3001ef22ef02e3f");

    // [MS-NLMP] §4.2.1 common values + §4.2.4 AV pairs (NbDomainName="Domain", NbComputerName="Server", EOL)
    const serverName = fromHex(
      "0200 0c00 44006f006d00610069006e00" + // MsvAvNbDomainName = "Domain"
        "0100 0c00 530065007200760065007200" + // MsvAvNbComputerName = "Server"
        "0000 0000", // MsvAvEOL
    );
    const res = computeNtlmv2Response({
      user: "User",
      password: "Password",
      userDomain: "Domain",
      serverChallenge: fromHex("0123456789abcdef"),
      clientChallenge: fromHex("aaaaaaaaaaaaaaaa"),
      time: 0n,
      serverName,
    });

    // [MS-NLMP] §4.2.4.2.2 NTLMv2 Response (NTProofStr)
    expect(hex(res.ntProofStr)).toBe("68cd0ab851e51c96aabc927bebef6a1c");
    // [MS-NLMP] §4.2.4.2.1 LMv2 Response
    expect(hex(res.lmChallengeResponse)).toBe("86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa");
    // [MS-NLMP] §4.2.4.1.2 Session Base Key
    expect(hex(res.sessionBaseKey)).toBe("8de40ccadbc14a82f15cb0ad0de95ca3");
    // [MS-NLMP] §4.2.4.2.3 Encrypted Session Key: RC4(KeyExchangeKey=SessionBaseKey, RandomSessionKey=0x55*16)
    expect(hex(rc4(res.sessionBaseKey, fromHex("55555555555555555555555555555555")))).toBe(
      "c5dad2544fc9799094ce1ce90bc9d03e",
    );
  });

  test("[MS-NLMP] §3.3.2 anonymous authentication special case", () => {
    const res = computeNtlmv2Response({
      user: "",
      password: "",
      userDomain: "",
      serverChallenge: fromHex("0123456789abcdef"),
      clientChallenge: fromHex("aaaaaaaaaaaaaaaa"),
      time: 0n,
      serverName: new Uint8Array(4),
    });
    expect(res.ntChallengeResponse.length).toBe(0);
    expect([...res.lmChallengeResponse]).toEqual([0]);
  });

  test("SHA-256 and HMAC-SHA256 match FIPS 180-4 / RFC 4231", async () => {
    expect(hex(await sha256(enc.encode("abc")))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      hex(await hmacSha256(enc.encode("Jefe"), enc.encode("what do ya want for nothing?"))),
    ).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    // Empty key & non-zero byteOffset subarrays
    expect(hex(await hmacSha256(new Uint8Array(0), enc.encode("abc")))).toBe(
      hex(await hmacSha256(new Uint8Array(64), enc.encode("abc"))),
    );
    const padded = enc.encode("xxabcxx");
    expect(hex(await sha256(padded.subarray(2, 5)))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("AES-128-CMAC matches RFC 4493 §4 official test vectors", async () => {
    const key = fromHex("2b7e151628aed2a6abf7158809cf4f3c");
    // Example 1: len = 0
    expect(hex(await aes128Cmac(key, new Uint8Array(0)))).toBe("bb1d6929e95937287fa37d129b756746");
    // Example 2: len = 16
    expect(hex(await aes128Cmac(key, fromHex("6bc1bee22e409f96e93d7e117393172a")))).toBe(
      "070a16b46b4d4144f79bdd9dd04a287c",
    );
    // Example 3: len = 40
    expect(
      hex(
        await aes128Cmac(
          key,
          fromHex(
            "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411",
          ),
        ),
      ),
    ).toBe("dfa66747de9ae63030ca32611497c827");
    // Example 4: len = 64
    expect(
      hex(
        await aes128Cmac(
          key,
          fromHex(
            "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51" +
              "30c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710",
          ),
        ),
      ),
    ).toBe("51f0bebf7e3b9d92fc49741779363cfe");
  });

  test("SMB2/3 signature and SP800-108 KDF produce expected lengths and zero header signature slot", async () => {
    const msg = new Uint8Array(64);
    msg.set([0xfe, 0x53, 0x4d, 0x42], 0);
    msg.fill(0xaa, 48, 64); // non-zero signature bytes must be zeroed before hashing
    const key = fromHex("000102030405060708090a0b0c0d0e0f");
    const sig2 = await computeSmb2Signature(0x0210, key, msg);
    const sig3 = await computeSmb2Signature(0x0300, key, msg);
    expect(sig2.length).toBe(16);
    expect(sig3.length).toBe(16);
    expect(hex(sig2)).not.toBe(hex(sig3));
    // Recomputing with zeroed signature slot yields identical signatures
    const zeroed = msg.slice();
    zeroed.fill(0, 48, 64);
    expect(hex(await computeSmb2Signature(0x0210, key, zeroed))).toBe(hex(sig2));
    expect(hex(await computeSmb2Signature(0x0300, key, zeroed))).toBe(hex(sig3));
    // What came through a Node socket is left as it is.
    const received = Buffer.from(msg);
    expect(hex(await computeSmb2Signature(0x0300, key, received))).toBe(hex(sig3));
    expect(hex(received)).toBe(hex(msg));

    const derived = await sp800108Kdf(
      key,
      enc.encode("SMB2AESCMAC\0"),
      enc.encode("SmbSign\0"),
      128,
    );
    expect(derived.length).toBe(16);
  });
});
