import { required as requireFixture } from "../../../std/testing/required.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { sign } from "../../../system/identity.ts";
import type { Program } from "../../../system/program/internal/program.ts";
import {
  systemTranscript,
  verifySystem,
} from "../../../system/identity/internal/system-signature.ts";
import { expect, test } from "bun:test";
import { generateKeypair, signBytes } from "../../../system/identity/internal/keys.ts";
import {
  VERSION,
  CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_PARTS,
  MAX_PIXELS,
  parseDecision,
  parseFrameMeta,
  parseHello,
  parseRequest,
  parseRequestCancel,
  parseSessionBinding,
  HELLO_TAG,
  REQUEST_TAG,
  DECISION_TAG,
  BINDING_TAG,
  helloFields,
  decisionFields,
  bindingFields,
  parseRemoteInput,
  inputMatchesControlLease,
  pngMatchesFrame,
  requestFields,
} from "./protocol.ts";

const key = "a".repeat(64);
const signature = "b".repeat(128);

test("discovery binds the signed identity to the transport sender and freshness", () => {
  const hello = { v: VERSION, name: "Host", pubkey: key, peerId: "peer", ts: 1000, sig: signature };
  expect(parseHello(hello, "peer", 1000)).toEqual(hello);
  expect(parseHello(hello, "other", 1000)).toBeNull();
  expect(parseHello(hello, "peer", 62_000)).toBeNull();
  expect(parseHello({ ...hello, name: "x".repeat(81) }, "peer", 1000)).toBeNull();
});

test("remote input rejects malformed values before renderer admission", () => {
  const base = {
    sid: "session-1",
    frame: 4,
    seq: 1,
    lease: 1,
    type: "pointer",
    sample: { type: "down", x: 20, y: 40, pointerId: 1, button: 0, buttons: 1 },
  };
  expect(parseRemoteInput(base, base.sid)).toEqual(base);
  expect(
    parseRemoteInput(
      { ...base, sample: { ...base.sample, background: true, streamCapture: "confirmed" } },
      base.sid,
    ),
  ).toEqual(base);
  expect(parseRemoteInput({ ...base, frame: 0 }, base.sid)).toBeNull();
  expect(
    parseRemoteInput({ ...base, sample: { ...base.sample, x: Infinity } }, base.sid),
  ).toBeNull();
  expect(
    parseRemoteInput({ ...base, sample: { ...base.sample, pointerId: 1000 } }, base.sid),
  ).toBeNull();
  expect(parseRemoteInput(base, "another-session")).toBeNull();
  expect(parseRemoteInput({ ...base, lease: 0 }, base.sid)).toBeNull();
  expect(parseRemoteInput({ ...base, lease: -1 }, base.sid)).toBeNull();
  expect(parseRemoteInput({ ...base, lease: 1.5 }, base.sid)).toBeNull();
  expect(parseRemoteInput({ ...base, lease: Number.MAX_SAFE_INTEGER + 1 }, base.sid)).toBeNull();
  expect(
    parseRemoteInput(
      {
        ...base,
        type: "key",
        sample: {
          kind: "down",
          key: "x".repeat(100),
          code: "KeyX",
          keyCode: 88,
          location: 0,
          repeat: false,
          composing: false,
          modifiers: { shift: false, alt: false, ctrl: false, meta: false },
        },
      },
      base.sid,
    ),
  ).toBeNull();
  const preedit = {
    sid: base.sid,
    frame: base.frame,
    seq: 2,
    lease: base.lease,
    type: "preedit",
    sample: { text: "にほん", start: 2, length: 1 },
  };
  expect(parseRemoteInput(preedit, base.sid)).toEqual(preedit);
  expect(
    parseRemoteInput({ ...preedit, sample: { ...preedit.sample, start: 4 } }, base.sid),
  ).toBeNull();
  expect(
    parseRemoteInput(
      { ...preedit, sample: { ...preedit.sample, text: "x".repeat(4097) } },
      base.sid,
    ),
  ).toBeNull();
  expect(
    parseRemoteInput({ ...preedit, type: "cancel-composition", sample: {} }, base.sid),
  ).toEqual({
    sid: base.sid,
    frame: base.frame,
    seq: 2,
    lease: base.lease,
    type: "cancel-composition",
    sample: {},
  });
});

test("input survives an in-flight frame ACK but never crosses a control grant", () => {
  const sample = requireFixture(
    parseRemoteInput(
      {
        sid: "session-1",
        frame: 12,
        seq: 5,
        lease: 3,
        type: "text",
        sample: { text: "hello" },
      },
      "session-1",
    ),
    'protocol.test.ts:124: expected parseRemoteInput( { sid: "session-1", frame: 12, seq: 5, lease: 3, type: "text", sample: { text: "hello" }, }, "session-1", )',
  );
  // Frame 12 may have reached the client while its ACK is still in flight.
  expect(inputMatchesControlLease(sample, 3, 10, 12)).toBe(true);
  expect(inputMatchesControlLease({ ...sample, frame: 10 }, 3, 10, 12)).toBe(true);
  expect(inputMatchesControlLease({ ...sample, frame: 9 }, 3, 10, 12)).toBe(false);
  expect(inputMatchesControlLease({ ...sample, frame: 13 }, 3, 10, 12)).toBe(false);
  expect(inputMatchesControlLease(sample, 4, 10, 12)).toBe(false);
  expect(inputMatchesControlLease(sample, 0, 10, 12)).toBe(false);
});

test("PNG dimensions are checked before handing encoded data to a decoder", () => {
  const png = new Uint8Array(33);
  png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(png.buffer);
  view.setUint32(16, 1280);
  view.setUint32(20, 720);
  expect(pngMatchesFrame(png, 1280, 720)).toBe(true);
  expect(pngMatchesFrame(png, 1280, 721)).toBe(false);
  view.setUint32(16, 100_000);
  expect(pngMatchesFrame(png, 1280, 720)).toBe(false);
  png[0] = 0;
  expect(pngMatchesFrame(png, 100_000, 720)).toBe(false);
});

test("requests and decisions cannot be redirected to another peer", () => {
  const request = {
    v: VERSION,
    id: "request-1",
    nonce: "nonce-01",
    from: "client",
    to: "host",
    pubkey: key,
    name: "Client",
    sig: signature,
  };
  expect(parseRequest(request, "client", "host")).toEqual(request);
  expect(parseRequest(request, "attacker", "host")).toBeNull();
  expect(parseRequest(request, "client", "another-host")).toBeNull();
  expect(requestFields(request)).not.toEqual(requestFields({ ...request, to: "another-host" }));
  const invited = { ...request, invite: "c".repeat(32) };
  expect(parseRequest(invited, "client", "host")).toEqual(invited);
  expect(parseRequest({ ...request, invite: "bad" }, "client", "host")).toBeNull();
  expect(parseRequestCancel({ v: VERSION, id: request.id, nonce: request.nonce })).toEqual({
    v: VERSION,
    id: request.id,
    nonce: request.nonce,
  });
  expect(parseRequestCancel({ v: VERSION, id: "bad", nonce: request.nonce })).toBeNull();
  expect(requestFields(invited)).not.toEqual(requestFields(request));
  const decision = {
    v: VERSION,
    id: request.id,
    nonce: request.nonce,
    from: "host",
    to: "client",
    pubkey: key,
    ok: true,
    reason: "",
    sid: "session-1",
    secret: "private-secret",
    sig: signature,
  };
  expect(parseDecision(decision, "host", "client")).toEqual(decision);
  expect(parseDecision({ ...decision, secret: "" }, "host", "client")).toBeNull();
  expect(parseDecision({ ...decision, ok: false }, "host", "client")).toBeNull();
  expect(
    parseDecision(
      { ...decision, ok: false, reason: "busy", sid: "", secret: "" },
      "host",
      "client",
    ),
  ).toMatchObject({ ok: false, reason: "busy" });
  expect(
    parseDecision(
      { ...decision, ok: false, reason: "expired", sid: "", secret: "" },
      "host",
      "client",
    ),
  ).toMatchObject({ reason: "expired" });
});

test("frame metadata bounds allocations and dimensions before reassembly", () => {
  const frame = {
    v: VERSION,
    sid: "session-1",
    frame: 1,
    encoding: "png",
    base: 0,
    part: 0,
    parts: 1,
    length: 100,
    width: 1280,
    height: 720,
    logicalWidth: 1280,
    logicalHeight: 720,
  };
  expect(parseFrameMeta(frame, frame.sid)).toEqual(frame);
  expect(parseFrameMeta(frame, "other-session")).toBeNull();
  expect(parseFrameMeta({ ...frame, part: 1 }, frame.sid)).toBeNull();
  expect(parseFrameMeta({ ...frame, encoding: "tiles" }, frame.sid)).toBeNull();
  expect(
    parseFrameMeta({ ...frame, frame: 2, encoding: "tiles", base: 1 }, frame.sid),
  ).toMatchObject({
    base: 1,
  });
  expect(
    parseFrameMeta({ ...frame, frame: 2, encoding: "tiles-deflate", base: 1 }, frame.sid),
  ).toMatchObject({ encoding: "tiles-deflate", base: 1 });
  expect(
    parseFrameMeta({ ...frame, frame: 2, encoding: "tiles-gzip", base: 1 }, frame.sid),
  ).toBeNull();
  expect(parseFrameMeta({ ...frame, length: MAX_IMAGE_BYTES + 1 }, frame.sid)).toBeNull();
  expect(parseFrameMeta({ ...frame, width: 4096, height: 4096 }, frame.sid)).toBeNull();
  expect(MAX_PIXELS).toBeLessThan(4096 * 4096);
  expect(CHUNK_BYTES * MAX_PARTS).toBeGreaterThanOrEqual(MAX_IMAGE_BYTES);
});

test("private-room binding is tied to the signed request nonce and transport peers", () => {
  const binding = {
    v: VERSION,
    sid: "session-1",
    nonce: "nonce-123",
    from: "client",
    to: "host",
    pubkey: key,
    sig: signature,
  };
  expect(parseSessionBinding(binding, "client", "host", "session-1", "nonce-123")).toEqual(binding);
  expect(parseSessionBinding(binding, "other", "host", "session-1", "nonce-123")).toBeNull();
  expect(parseSessionBinding(binding, "client", "host", "session-1", "other")).toBeNull();
});

test("signed private-room binding fails after session or peer substitution", async () => {
  const keypair = generateKeypair();
  const body = {
    sid: "session-1",
    nonce: "nonce-123",
    from: "client",
    to: "host",
    pubkey: keypair.nostrPubkey,
  };
  const signature = bytesToHex(
    await signBytes(keypair.nostrPrivKey, systemTranscript(BINDING_TAG, bindingFields(body))),
  );
  expect(await verifySystem(body.pubkey, BINDING_TAG, bindingFields(body), signature)).toBe(true);
  expect(
    await verifySystem(
      body.pubkey,
      BINDING_TAG,
      bindingFields({ ...body, sid: "session-2" }),
      signature,
    ),
  ).toBe(false);
  expect(
    await verifySystem(
      body.pubkey,
      BINDING_TAG,
      bindingFields({ ...body, from: "attacker" }),
      signature,
    ),
  ).toBe(false);
});

test("v2 credentials are rejected at every remote desktop parser", () => {
  const base = {
    v: VERSION,
    id: "request-1",
    nonce: "nonce-01",
    from: "client",
    to: "host",
    pubkey: key,
    name: "Client",
    sig: signature,
  };
  expect(
    parseHello(
      { v: 2, name: "Host", pubkey: key, peerId: "peer", ts: 1000, sig: signature },
      "peer",
      1000,
    ),
  ).toBeNull();
  expect(parseRequest({ ...base, v: 2 }, "client", "host")).toBeNull();
  expect(
    parseDecision(
      { ...base, v: 2, ok: true, reason: "", sid: "session-1", secret: "secret" },
      "client",
      "host",
    ),
  ).toBeNull();
  expect(
    parseSessionBinding(
      {
        v: 2,
        sid: "session-1",
        nonce: "nonce-01",
        from: "client",
        to: "host",
        pubkey: key,
        sig: signature,
      },
      "client",
      "host",
      "session-1",
      "nonce-01",
    ),
  ).toBeNull();
});

test("all four remote credentials reject raw signatures and program signing", async () => {
  const kp = generateKeypair();
  const hello = { name: "Host", pubkey: kp.nostrPubkey, peerId: "host", ts: 1000 };
  const request = {
    v: VERSION,
    id: "request-1",
    nonce: "nonce-01",
    from: "client",
    to: "host",
    pubkey: kp.nostrPubkey,
    name: "Client",
  };
  const decision = {
    v: VERSION,
    id: "request-1",
    nonce: "nonce-01",
    from: "host",
    to: "client",
    pubkey: kp.nostrPubkey,
    ok: true,
    reason: "" as const,
    sid: "session-1",
    secret: "secret",
  };
  const binding = {
    sid: "session-1",
    nonce: "nonce-01",
    from: "client",
    to: "host",
    pubkey: kp.nostrPubkey,
  };
  const cases = [
    [HELLO_TAG, helloFields(hello), "yore-remote-hello-v2"],
    [REQUEST_TAG, requestFields(request), "yore-remote-request-v2"],
    [DECISION_TAG, decisionFields(decision), "yore-remote-decision-v2"],
    [BINDING_TAG, bindingFields(binding), "yore-remote-session-bind-v2"],
  ] as const;
  for (const [tag, fields, oldTag] of cases) {
    const good = bytesToHex(await signBytes(kp.nostrPrivKey, systemTranscript(tag, fields)));
    expect(await verifySystem(kp.nostrPubkey, tag, fields, good)).toBe(true);
    const raw = bytesToHex(
      await signBytes(
        kp.nostrPrivKey,
        new TextEncoder().encode(JSON.stringify([oldTag, ...fields])),
      ),
    );
    expect(await verifySystem(kp.nostrPubkey, tag, fields, raw)).toBe(false);
    {
      expect(sign(systemTranscript(tag, fields), { program: {} as Program })).rejects.toMatchObject(
        { code: "PERMISSION_DENIED" },
      );
      await Promise.resolve();
    }
  }
});
