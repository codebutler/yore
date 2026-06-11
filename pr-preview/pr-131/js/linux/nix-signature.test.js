// @ts-nocheck
// Tests for narinfo Sig: verification (Phase E/N2). Headless (bun): WebCrypto
// Ed25519, no kernel/network. Uses self-generated keys so it's deterministic and
// offline; the fingerprint FORMAT is asserted byte-exact to Nix separately.
import { test, expect, describe } from "bun:test";
import {
  fingerprint,
  verifyNarInfoSig,
  parseKeyToken,
  CACHE_NIXOS_ORG_KEY,
} from "./nix-signature.js";

const b64 = (u8) => btoa(String.fromCharCode(...u8));

async function makeKey(name) {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { name, kp, trusted: name + ":" + b64(pub) };
}
async function sign(key, info) {
  const msg = new TextEncoder().encode(fingerprint(info));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key.kp.privateKey, msg));
  return key.name + ":" + b64(sig);
}
const baseInfo = () => ({
  storePath: "/nix/store/00000000000000000000000000000001-foo-1.0",
  narHash: "sha256:1ygl64kmxk38gf60bz7cwyrjx7hz1bjr52fpcp1lxn4lwapdhnjv",
  narSize: 1234,
  references: [],
  sigs: [],
});

describe("nix-signature", () => {
  test("fingerprint is byte-exact to Nix (refs expanded to full store paths)", () => {
    expect(
      fingerprint({
        storePath: "/nix/store/aaa-foo",
        narHash: "sha256:xxx",
        narSize: 42,
        references: ["bbb-bar", "/nix/store/ccc-baz"], // basename + already-full both expand
      }),
    ).toBe("1;/nix/store/aaa-foo;sha256:xxx;42;/nix/store/bbb-bar,/nix/store/ccc-baz");
    // No references → trailing empty field.
    expect(
      fingerprint({
        storePath: "/nix/store/aaa-foo",
        narHash: "sha256:xxx",
        narSize: 0,
        references: [],
      }),
    ).toBe("1;/nix/store/aaa-foo;sha256:xxx;0;");
  });

  test("a valid signature under a trusted key verifies", async () => {
    const key = await makeKey("cb-cache-1");
    const info = baseInfo();
    info.sigs = [await sign(key, info)];
    expect(await verifyNarInfoSig(info, [key.trusted])).toBe(true);
  });

  test("a tampered narinfo fails (signature is over the fingerprint)", async () => {
    const key = await makeKey("cb-cache-1");
    const info = baseInfo();
    info.sigs = [await sign(key, info)];
    info.narSize = 9999; // flip a signed field after signing
    expect(await verifyNarInfoSig(info, [key.trusted])).toBe(false);
  });

  test("a signature from an untrusted key is rejected", async () => {
    const signer = await makeKey("cb-cache-1");
    const other = await makeKey("cb-cache-1"); // same NAME, different key
    const info = baseInfo();
    info.sigs = [await sign(signer, info)];
    expect(await verifyNarInfoSig(info, [other.trusted])).toBe(false);
  });

  test("no trusted keys → not trusted", async () => {
    const key = await makeKey("cb-cache-1");
    const info = baseInfo();
    info.sigs = [await sign(key, info)];
    expect(await verifyNarInfoSig(info, [])).toBe(false);
    expect(await verifyNarInfoSig(info, undefined)).toBe(false);
  });

  test("among several signatures, one trusted+valid is enough", async () => {
    const trusted = await makeKey("good-1");
    const untrusted = await makeKey("evil-1");
    const info = baseInfo();
    info.sigs = [await sign(untrusted, info), await sign(trusted, info)];
    expect(await verifyNarInfoSig(info, [trusted.trusted])).toBe(true);
    // Only the untrusted key pinned → rejected.
    expect(
      await verifyNarInfoSig(
        info,
        [untrusted.trusted].filter((k) => k === "nope"),
      ),
    ).toBe(false);
  });

  test("parseKeyToken splits name:base64 and rejects garbage", () => {
    const p = parseKeyToken(CACHE_NIXOS_ORG_KEY);
    expect(p.name).toBe("cache.nixos.org-1");
    expect(p.bytes.length).toBe(32); // ed25519 public key
    expect(parseKeyToken("no-colon")).toBeNull();
    expect(parseKeyToken("name:")).toBeNull();
  });
});
