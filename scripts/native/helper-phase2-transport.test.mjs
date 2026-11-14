import { expect, test } from "bun:test";
import { admitPhase2Event, openPhase2PatternTransport } from "./helper-phase2-transport.mjs";

const status = {
  mappedGenerations: 1,
  mappedBytes: 64n,
  queuedFrames: 0,
  pendingCommits: 0,
  pendingLifecycle: 0,
  inputRecovering: false,
  inputLive: true,
  eof: false,
};
const offer = {
  type: "surface-offer",
  generation: 1n,
  geometryRevision: 2n,
  width: 4,
  height: 4,
  rowBytes: 16,
  mappingBytes: 64n,
  scale: 1,
};

test("preserves the addon and nonenumerable native method receivers", () => {
  const receiver = {};
  const addon = {};
  Object.defineProperty(addon, "openPhase2PatternTransport", {
    value: function () {
      expect(this).toBe(addon);
      return receiver;
    },
  });
  Object.defineProperty(receiver, "status", {
    value: function () {
      expect(this).toBe(receiver);
      return status;
    },
  });
  Object.defineProperty(receiver, "sendHeartbeat", {
    value: function (counter, time) {
      expect(this).toBe(receiver);
      expect([counter, time]).toEqual([1n, 2n]);
    },
  });
  Object.defineProperty(receiver, "dispose", {
    value: function () {
      expect(this).toBe(receiver);
    },
  });
  const transport = openPhase2PatternTransport(addon);
  expect(transport.status()).toEqual(status);
  transport.sendHeartbeat(1n, 2n);
  transport.dispose();
});

test("admits C++ lifecycle envelopes and uses the shared native-input validator", () => {
  const events = [
    { type: "hello", session: 1n, helperPid: 123 },
    offer,
    { type: "frame-release", generation: 1n, sequence: 2n, slot: 0, disposition: 1 },
    { type: "retire-request", generation: 1n, reason: 1 },
    { type: "surface-retire", generation: 1n },
    { type: "surface-rejected", generation: 2n, reason: "capacity-exceeded" },
    { type: "fixture-idle-begin", generation: 1n },
    { type: "fixture-invalidate", generation: 1n },
    { type: "shutdown-request", reason: 0 },
    { type: "eof" },
    {
      type: "native-input-batch",
      session: 1n,
      observations: [
        {
          kind: 6,
          epoch: 1n,
          firstSequence: 1n,
          lastSequence: 1n,
          timestampNanoseconds: 2n,
          focused: true,
        },
      ],
    },
  ];
  const transport = openPhase2PatternTransport({
    openPhase2PatternTransport: () => ({ poll: () => events }),
  });
  expect(transport.poll()).toEqual(events);
  expect(() => admitPhase2Event({ ...offer, generation: "1" })).toThrow();
  expect(() =>
    admitPhase2Event({ type: "native-input-batch", session: 1n, observations: [] }),
  ).toThrow();
});

test("validates commit/backpressure output while forwarding invalid test arguments unchanged", () => {
  const pixels = new Int8Array(4);
  const nativeFailure = Object.assign(new Error("invalid pixels"), {
    code: "ERR_NATIVE_PATTERN_ARGUMENT",
  });
  const transport = openPhase2PatternTransport({
    openPhase2PatternTransport: () => ({
      commitBgraFrame(generation, sequence, received, width, height, rowBytes) {
        expect([generation, sequence, width, height, rowBytes]).toEqual([1n, 2n, 1.5, 1, 4]);
        expect(received).toBe(pixels);
        throw nativeFailure;
      },
      acceptSurface: () => ({ accepted: false, reason: "backpressured" }),
      rejectSurface: () => ({ rejected: true }),
    }),
  });
  let observed;
  try {
    transport.commitBgraFrame(1n, 2n, pixels, 1.5, 1, 4);
  } catch (error) {
    observed = error;
  }
  expect(observed).toBe(nativeFailure);
  expect(transport.acceptSurface(1n)).toEqual({ accepted: false, reason: "backpressured" });
  expect(transport.rejectSurface(1n)).toEqual({ rejected: true });
});

test("rejects malformed native responses instead of treating them as typed values", () => {
  const transport = openPhase2PatternTransport({
    openPhase2PatternTransport: () => ({
      status: () => ({ ...status, mappedBytes: 64 }),
      acceptSurface: () => ({ accepted: "yes" }),
      commitBgraFrame: () => ({ accepted: true, slot: 0, checksum: 1n }),
    }),
  });
  expect(() => transport.status()).toThrow();
  expect(() => transport.acceptSurface(1n)).toThrow();
  expect(() => transport.commitBgraFrame(1n, 1n, new Uint8Array(4), 1, 1, 4)).toThrow();
  expect(() => openPhase2PatternTransport({ openPhase2PatternTransport: () => null })).toThrow();
});
