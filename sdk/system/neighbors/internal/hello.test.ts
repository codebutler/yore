import { describe, expect, test, spyOn } from "bun:test";
import { generateKeypair, signBytes } from "../../identity/internal/keys.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { sign } from "../../identity.ts";
import type { Program } from "../../program/internal/program.ts";
import { systemTranscript } from "../../identity/internal/system-signature.ts";
import { helloFields, verifyHello } from "./hello.ts";
import { HELLO_MAX_AGE_MS, HELLO_TAG, PROTOCOL_VERSION } from "./protocol.ts";

const now = 1_000_000;
async function signed(
  body: { v: number; hostname: string; pubkey: string; peerId: string; ts: number },
  key: Uint8Array,
) {
  return {
    ...body,
    sig: bytesToHex(await signBytes(key, systemTranscript(HELLO_TAG, helloFields(body)))),
  };
}

describe("Neighbors hello authentication", () => {
  test("binds identity and peer and rejects tampering and old raw signatures", async () => {
    const id = generateKeypair();
    const other = generateKeypair();
    const body = {
      v: PROTOCOL_VERSION,
      hostname: "violet",
      pubkey: id.nostrPubkey,
      peerId: "transport-a",
      ts: now,
    };
    const hello = await signed(body, id.nostrPrivKey);
    expect(await verifyHello(hello, "transport-a", new Map(), now)).toEqual(hello);
    expect(await verifyHello(hello, "transport-b", new Map(), now)).toBeNull();
    expect(
      await verifyHello({ ...hello, hostname: "forged" }, "transport-a", new Map(), now),
    ).toBeNull();
    expect(
      await verifyHello({ ...hello, pubkey: other.nostrPubkey }, "transport-a", new Map(), now),
    ).toBeNull();
    expect(await verifyHello({ ...hello, v: 1 }, "transport-a", new Map(), now)).toBeNull();
    const old = bytesToHex(
      await signBytes(
        id.nostrPrivKey,
        new TextEncoder().encode(
          JSON.stringify([1, body.hostname, body.pubkey, body.peerId, body.ts]),
        ),
      ),
    );
    expect(await verifyHello({ ...hello, sig: old }, "transport-a", new Map(), now)).toBeNull();
    {
      expect(
        sign(systemTranscript(HELLO_TAG, helloFields(body)), { program: {} as Program }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await Promise.resolve();
    }
  });

  test("three minute window, increasing timestamps and one skew warning per peer", async () => {
    const id = generateKeypair();
    const body = {
      v: PROTOCOL_VERSION,
      hostname: "violet",
      pubkey: id.nostrPubkey,
      peerId: "peer",
      ts: now,
    };
    const hello = await signed(body, id.nostrPrivKey);
    const seen = new Map<string, number>();
    expect(await verifyHello(hello, "peer", seen, now)).toEqual(hello);
    expect(await verifyHello(hello, "peer", seen, now)).toBeNull();
    expect(seen.get("peer")).toBe(now);
    const older = await signed({ ...body, ts: now - 1 }, id.nostrPrivKey);
    expect(await verifyHello(older, "peer", seen, now)).toBeNull();
    const newer = await signed({ ...body, ts: now + 1 }, id.nostrPrivKey);
    expect(await verifyHello(newer, "peer", seen, now)).toEqual(newer);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const warned = new Map<string, number>();
      for (const ts of [now - HELLO_MAX_AGE_MS - 1, now + HELLO_MAX_AGE_MS + 1]) {
        const stale = await signed({ ...body, ts }, id.nostrPrivKey);
        expect(await verifyHello(stale, "peer", new Map(), now, warned)).toBeNull();
      }
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
    expect(await verifyHello({ ...hello, ts: 1.5 }, "peer", new Map(), now)).toBeNull();
  });

  test("prunes replay and skew entries once their freshness window expires", async () => {
    const id = generateKeypair();
    const body = {
      v: PROTOCOL_VERSION,
      hostname: "violet",
      pubkey: id.nostrPubkey,
      peerId: "current",
      ts: now,
    };
    const hello = await signed(body, id.nostrPrivKey);
    const expired = now - HELLO_MAX_AGE_MS - 1;
    const seen = new Map([
      ["expired", expired],
      ["boundary", expired + 1],
    ]);
    const warnedSkew = new Map([
      ["expired", expired],
      ["boundary", expired + 1],
    ]);
    expect(await verifyHello(hello, "current", seen, now, warnedSkew)).toEqual(hello);
    expect([...seen.keys()]).toEqual(["boundary", "current"]);
    expect([...warnedSkew.keys()]).toEqual(["boundary"]);
  });
});
