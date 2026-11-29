import { expect, test, spyOn } from "bun:test";
import { generateKeypair, signBytes } from "../../identity/internal/keys.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { sign } from "../../identity.ts";
import type { Program } from "../../program/internal/program.ts";
import { systemTranscript, verifySystem } from "../../identity/internal/system-signature.ts";
import {
  OFFER_TAG,
  HELLO_TAG,
  DECIDE_TAG,
  HELLO_MAX_AGE_MS,
  PROTOCOL_VERSION,
  newSessionId,
  validRequestId,
  offerFields,
  helloFields,
  decideFields,
} from "./protocol.ts";
import { verifyHello, verifyDecision } from "./auth.ts";

test("a system signed shell offer binds caller, host, key, name and request", async () => {
  const keypair = generateKeypair();
  const offer = {
    v: PROTOCOL_VERSION,
    reqId: "req-1",
    pubkey: keypair.nostrPubkey,
    screenName: "Ada",
  };
  const fields = offerFields(offer, "client", "host");
  const sig = bytesToHex(
    await signBytes(keypair.nostrPrivKey, systemTranscript(OFFER_TAG, fields)),
  );
  const check = (o: typeof offer, from: string, to: string, pubkey = o.pubkey) =>
    verifySystem(pubkey, OFFER_TAG, offerFields(o, from, to), sig);
  expect(await check(offer, "client", "host")).toBe(true);
  expect(await check(offer, "attacker", "host")).toBe(false);
  expect(await check(offer, "client", "other-host")).toBe(false);
  expect(await check({ ...offer, screenName: "Eve" }, "client", "host")).toBe(false);
  expect(await check({ ...offer, reqId: "req-2" }, "client", "host")).toBe(false);
  expect(await check(offer, "client", "host", generateKeypair().nostrPubkey)).toBe(false);
  const old = bytesToHex(
    await signBytes(
      keypair.nostrPrivKey,
      new TextEncoder().encode(JSON.stringify(["yore-shell-offer-v2", ...fields])),
    ),
  );
  expect(await verifySystem(offer.pubkey, OFFER_TAG, fields, old)).toBe(false);
  {
    expect(
      sign(systemTranscript(OFFER_TAG, fields), { program: {} as Program }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await Promise.resolve();
  }
});

test("a shell hello authenticates the transport peer before joining the roster", async () => {
  const host = generateKeypair();
  const hello = {
    v: PROTOCOL_VERSION,
    hostname: "Bob",
    pubkey: host.nostrPubkey,
    serving: true,
    ts: Date.now(),
  };
  const sig = bytesToHex(
    await signBytes(
      host.nostrPrivKey,
      systemTranscript(HELLO_TAG, helloFields(hello, "host-peer")),
    ),
  );
  const seen = new Map<string, number>();
  expect(await verifyHello({ ...hello, sig }, "host-peer", seen)).toBe(true);
  expect(await verifyHello({ ...hello, sig }, "host-peer", seen)).toBe(false);
  expect(await verifyHello({ ...hello, ts: hello.ts - 1, sig }, "host-peer", seen)).toBe(false);
  expect(await verifyHello({ ...hello, sig }, "other-peer", new Map())).toBe(false);
  expect(await verifyHello({ ...hello, hostname: "Eve", sig }, "host-peer", new Map())).toBe(false);
  expect(
    await verifyHello(
      { ...hello, pubkey: generateKeypair().nostrPubkey, sig },
      "host-peer",
      new Map(),
    ),
  ).toBe(false);
  expect(await verifyHello({ ...hello, serving: false, sig }, "host-peer", new Map())).toBe(false);
  expect(await verifyHello({ ...hello, ts: hello.ts - 120_000, sig }, "host-peer", new Map())).toBe(
    false,
  );
  expect(await verifyHello({ ...hello, v: 3, sig }, "host-peer", new Map())).toBe(false);
  expect(await verifyHello({ ...hello, sig: "" }, "host-peer", new Map())).toBe(false);
  const disconnected = new Map<string, number>();
  expect(
    await verifyHello(
      { ...hello, sig },
      "host-peer",
      disconnected,
      hello.ts,
      undefined,
      () => false,
    ),
  ).toBe(false);
  expect(disconnected.size).toBe(0);
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const warned = new Set<string>();
    for (const ts of [hello.ts - HELLO_MAX_AGE_MS - 1, hello.ts + HELLO_MAX_AGE_MS + 1]) {
      expect(
        await verifyHello({ ...hello, ts, sig }, "host-peer", new Map(), hello.ts, warned),
      ).toBe(false);
    }
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
  const oldSig = bytesToHex(
    await signBytes(
      host.nostrPrivKey,
      new TextEncoder().encode(
        JSON.stringify(["yore-shell-hello-v3", ...helloFields(hello, "host-peer")]),
      ),
    ),
  );
  expect(await verifyHello({ ...hello, sig: oldSig }, "host-peer", new Map())).toBe(false);
  {
    expect(
      sign(systemTranscript(HELLO_TAG, helloFields(hello, "host-peer")), {
        program: {} as Program,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await Promise.resolve();
  }
});

test("session ids are unpredictable and malformed request ids are refused", () => {
  const a = newSessionId();
  const b = newSessionId();
  expect(a).toMatch(/^p2p-[0-9a-f]{32}$/);
  expect(b).not.toBe(a);
  expect(validRequestId("req-1")).toBe(true);
  expect(validRequestId("")).toBe(false);
  expect(validRequestId("x".repeat(65))).toBe(false);
  expect(validRequestId({ value: "req-1" })).toBe(false);
});

test("a shell decision authenticates the selected host and pending request", async () => {
  const host = generateKeypair();
  const decide = { v: PROTOCOL_VERSION, reqId: "req-1", ok: true, sid: "session-1", sig: "" };
  const sig = bytesToHex(
    await signBytes(
      host.nostrPrivKey,
      systemTranscript(DECIDE_TAG, decideFields(decide, "host-peer", "client-peer")),
    ),
  );
  const signed = { ...decide, sig };
  const check = (
    payload: typeof signed,
    from = "host-peer",
    to = "client-peer",
    pubkey = host.nostrPubkey,
  ) => verifyDecision(payload, from, to, pubkey, "req-1");
  expect(await check(signed)).toBe(true);
  expect(await check(signed, "attacker-peer")).toBe(false);
  expect(await check(signed, "host-peer", "other-client")).toBe(false);
  expect(await check(signed, "host-peer", "client-peer", generateKeypair().nostrPubkey)).toBe(
    false,
  );
  expect(await check({ ...signed, reqId: "req-2" })).toBe(false);
  expect(await check({ ...signed, sid: "session-2" })).toBe(false);
  expect(await check({ ...signed, ok: false })).toBe(false);
  expect(await check({ ...signed, error: "EDENIED" })).toBe(false);
  expect(await check({ ...signed, v: 3 })).toBe(false);
  expect(
    await verifyDecision(signed, "host-peer", "client-peer", host.nostrPubkey, "other-request"),
  ).toBe(false);
  expect(await check({ ...signed, sig: "" })).toBe(false);
  const denied = { v: PROTOCOL_VERSION, reqId: "req-1", ok: false, error: "EDENIED" };
  const deniedSig = bytesToHex(
    await signBytes(
      host.nostrPrivKey,
      systemTranscript(DECIDE_TAG, decideFields(denied, "host-peer", "client-peer")),
    ),
  );
  expect(
    await verifyDecision(
      { ...denied, sig: deniedSig },
      "host-peer",
      "client-peer",
      host.nostrPubkey,
      "req-1",
    ),
  ).toBe(true);
  const oldSig = bytesToHex(
    await signBytes(
      host.nostrPrivKey,
      new TextEncoder().encode(
        JSON.stringify([
          "yore-shell-decide-v3",
          ...decideFields(decide, "host-peer", "client-peer"),
        ]),
      ),
    ),
  );
  expect(await check({ ...signed, sig: oldSig })).toBe(false);
  {
    expect(
      sign(systemTranscript(DECIDE_TAG, decideFields(decide, "host-peer", "client-peer")), {
        program: {} as Program,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await Promise.resolve();
  }
});
