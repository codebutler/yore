import { X509Certificate } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  generateLocalCa,
  isAllowedTlsHostname,
  loadLocalCaFromStored,
  mintLeafCertificate,
  normalizeTlsHostname,
  p1363ToDerSignature,
} from "./tls-x509.ts";
import { createLocalCaStore } from "./local-ca.ts";

const KEY_A = "a1b2c3d4e5f6789012345678abcdef01";
const KEY_B = "fedcba9876543210abcdef0123456789";

describe("isAllowedTlsHostname", () => {
  test("accepts valid *.yore.internal and yore.internal hostnames", () => {
    expect(isAllowedTlsHostname("yore.internal")).toBe(true);
    expect(isAllowedTlsHostname("local.yore.internal")).toBe(true);
    expect(isAllowedTlsHostname(`alice-${KEY_A}.yore.internal`)).toBe(true);
    expect(isAllowedTlsHostname(`alice-${KEY_A}.${KEY_B}.yore.internal`)).toBe(true);
    expect(isAllowedTlsHostname(`${KEY_A}.${KEY_B}.pk.yore.internal`)).toBe(true);
    expect(isAllowedTlsHostname("ALICE-1234.YORE.INTERNAL.")).toBe(true);
    expect(normalizeTlsHostname("  ALICE.YORE.INTERNAL. ")).toBe("alice.yore.internal");
  });

  test("rejects public domains, lookalikes, wildcards, IP literals, and bad labels", () => {
    expect(isAllowedTlsHostname("example.com")).toBe(false);
    expect(isAllowedTlsHostname("google.com")).toBe(false);
    expect(isAllowedTlsHostname("yore.internal.evil.com")).toBe(false);
    expect(isAllowedTlsHostname("notyore.internal")).toBe(false);
    expect(isAllowedTlsHostname("*.yore.internal")).toBe(false);
    expect(isAllowedTlsHostname("10.0.2.1")).toBe(false);
    expect(isAllowedTlsHostname("[fdcb:0:9::1]")).toBe(false);
    expect(isAllowedTlsHostname("")).toBe(false);
    expect(isAllowedTlsHostname("-bad.yore.internal")).toBe(false);
    expect(isAllowedTlsHostname("bad-.yore.internal")).toBe(false);
    expect(isAllowedTlsHostname("bad_name.yore.internal")).toBe(false);
    expect(isAllowedTlsHostname(`${"a".repeat(64)}.yore.internal`)).toBe(false);
  });
});

describe("X.509 v3 Local CA & leaf minting", () => {
  test("generates a valid ECDSA P-256 Root CA and signed leaf cert for *.yore.internal", async () => {
    const ca = await generateLocalCa();
    const caX509 = new X509Certificate(ca.certPem);
    expect(caX509.ca).toBe(true);
    expect(caX509.subject).toContain("CN=Yore Local CA");
    expect(caX509.subject).toContain("O=Yore");
    expect(caX509.verify(caX509.publicKey)).toBe(true);

    const host = `alice-${KEY_A}.${KEY_B}.yore.internal`;
    const leaf = await mintLeafCertificate(ca, host);
    const leafX509 = new X509Certificate(leaf.certPem);
    expect(leafX509.ca).toBe(false);
    expect(leafX509.checkIssued(caX509)).toBe(true);
    expect(leafX509.verify(caX509.publicKey)).toBe(true);
    expect(leafX509.subjectAltName).toBe(`DNS:${host}`);
    expect(leafX509.checkHost(host)).toBe(host);
    expect(leafX509.checkHost("other.yore.internal")).toBeUndefined();
    expect(leafX509.checkHost("example.com")).toBeUndefined();
  });

  test("refuses to mint a leaf certificate for non-yore.internal domains", async () => {
    const ca = await generateLocalCa();
    const err1 = await mintLeafCertificate(ca, "example.com").then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(err1)).toMatch(/disallowed hostname/);
    const err2 = await mintLeafCertificate(ca, "yore.internal.attacker.test").then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(err2)).toMatch(/disallowed hostname/);
  });

  test("round-trips a persisted CA through StoredLocalCa without changing identity", async () => {
    const ca = await generateLocalCa();
    const reloaded = await loadLocalCaFromStored(ca.stored);
    expect(reloaded.certPem).toBe(ca.certPem);
    expect([...reloaded.ski]).toEqual([...ca.ski]);

    const host = `bob-${KEY_A}.yore.internal`;
    const leaf = await mintLeafCertificate(reloaded, host);
    const caX509 = new X509Certificate(ca.certPem);
    const leafX509 = new X509Certificate(leaf.certPem);
    expect(leafX509.verify(caX509.publicKey)).toBe(true);
    expect(leafX509.checkHost(host)).toBe(host);
  });

  test("p1363ToDerSignature handles leading zeros and high-bit padding", () => {
    const raw = new Uint8Array(64);
    raw[0] = 0x00;
    raw[1] = 0x80; // needs 0x00 sign pad after stripping leading zero
    raw[31] = 0x01;
    raw[32] = 0x7f; // positive, no sign pad
    raw[63] = 0x02;
    const der = p1363ToDerSignature(raw);
    expect(der[0]).toBe(0x30); // SEQUENCE
    expect(der[2]).toBe(0x02); // INTEGER r
    expect(der[3]).toBe(32); // 0x00 + 31 bytes
    expect(der[4]).toBe(0x00);
    expect(der[5]).toBe(0x80);
  });
});

describe("createLocalCaStore", () => {
  test("persists CA across instances, caches leaves, deduplicates concurrent mints, and enforces LRU cap", async () => {
    const backing = new Map<string, string>();
    const storage = {
      get: (k: string) => backing.get(k) ?? null,
      set: (k: string, v: string) => {
        backing.set(k, v);
      },
    };

    const storeA = createLocalCaStore({ storage, maxCacheEntries: 2 });
    const pemA = await storeA.getCaPem();
    expect(pemA).toContain("-----BEGIN CERTIFICATE-----");

    // Second store reading the same profile storage gets the exact same Root CA.
    const storeB = createLocalCaStore({ storage, maxCacheEntries: 2 });
    expect(await storeB.getCaPem()).toBe(pemA);

    // Concurrent mints for the same host share one minted leaf cert.
    const host1 = `alice-${KEY_A}.yore.internal`;
    const [l1a, l1b] = await Promise.all([storeB.getLeafCert(host1), storeB.getLeafCert(host1)]);
    expect(l1a).toBe(l1b);
    expect(storeB.cacheSize()).toBe(1);

    // Disallowed host fails without touching cache.
    const err = await storeB.getLeafCert("example.com").then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(err)).toMatch(/not under an allowed TLS zone/);
    expect(storeB.cacheSize()).toBe(1);

    // LRU cap of 2 evicts oldest entry.
    await storeB.getLeafCert(`bob-${KEY_A}.yore.internal`);
    await storeB.getLeafCert(`carol-${KEY_A}.yore.internal`);
    expect(storeB.cacheSize()).toBe(2);
  });

  test("regenerates CA if persisted payload is corrupted", async () => {
    const backing = new Map<string, string>([["k", "{broken-json"]]);
    const store = createLocalCaStore({
      storageKey: "k",
      storage: {
        get: (k: string) => backing.get(k) ?? null,
        set: (k: string, v: string) => {
          backing.set(k, v);
        },
      },
    });
    const pem = await store.getCaPem();
    const x509 = new X509Certificate(pem);
    expect(x509.ca).toBe(true);
  });
});
