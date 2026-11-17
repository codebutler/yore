import { required as requireFixture } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  mintGuestIdentity,
  serializeGuestIdentity,
  restoreGuestIdentity,
} from "./guest-identity.ts";
import { verifyBytes, signBytes } from "../../identity/internal/keys.ts";
import { hexToBytes } from "../../../std/hex.ts";
import { bytesToHex } from "../../../std/hex.ts";

describe("mintGuestIdentity", () => {
  test("mints distinct keypairs per call", () => {
    const a = mintGuestIdentity("Alice");
    const b = mintGuestIdentity("Bob");
    expect(a.signingPubkey).not.toBe(b.signingPubkey);
    expect(a.screenName).toBe("Alice");
    expect(b.screenName).toBe("Bob");
    expect(a.signingPubkey).toHaveLength(64);
    expect(a.signingPrivateKey.byteLength).toBe(32);
  });

  test("keypair signs and verifies", async () => {
    const id = mintGuestIdentity("SigTest");
    const msg = new TextEncoder().encode("hello");
    const sig = await signBytes(id.signingPrivateKey, msg);
    expect(await verifyBytes(id.signingPubkey, msg, sig)).toBe(true);
  });

  test("serialize/restore round-trip", async () => {
    const id = mintGuestIdentity("Cookie");
    const wire = serializeGuestIdentity(id);
    const back = restoreGuestIdentity(wire);
    expect(back).not.toBeNull();
    expect(requireFixture(back, "guest-identity.test.ts:34: expected back").signingPubkey).toBe(
      id.signingPubkey,
    );
    expect(requireFixture(back, "guest-identity.test.ts:35: expected back").screenName).toBe(
      "Cookie",
    );
    expect(
      bytesToHex(
        requireFixture(back, "guest-identity.test.ts:36: expected back").signingPrivateKey,
      ),
    ).toBe(wire.privHex);
    const msg = hexToBytes("abcd");
    const sig = await signBytes(
      requireFixture(back, "guest-identity.test.ts:38: expected back").signingPrivateKey,
      msg,
    );
    expect(
      await verifyBytes(
        requireFixture(back, "guest-identity.test.ts:39: expected back").signingPubkey,
        msg,
        sig,
      ),
    ).toBe(true);
  });

  test("restore rejects bad material", () => {
    expect(restoreGuestIdentity({ privHex: "zz", pubkey: "aa", screenName: "x" })).toBeNull();
    expect(restoreGuestIdentity({ privHex: "", pubkey: "", screenName: "x" })).toBeNull();
  });
});
