import { expect, test } from "bun:test";
import { openPhase1Transport, nativeErrorProperty } from "./helper-phase1-transport.mjs";

test("phase-1 N-API transport retains the receiver and validates its actual wire envelopes", () => {
  const calls = [];
  const transport = {
    poll() {
      expect(this).toBe(transport);
      return [
        { type: "hello", session: 1n, generation: 2n, helperPid: 100 },
        { type: "shutdown-request", reason: 3 },
        { type: "protocol-error", code: 4 },
        { type: "eof" },
      ];
    },
    status() {
      expect(this).toBe(transport);
      return {
        helloReceived: true,
        helloAckSent: true,
        eof: false,
        queuedFrames: 0,
        queuedBytes: 0,
        closeOnExec: true,
        session: 1n,
        generation: 2n,
      };
    },
    /** @param {bigint} counter @param {bigint} time */
    sendHeartbeat(counter, time) {
      expect(this).toBe(transport);
      calls.push([counter, time]);
    },
    sendHelloAck() {
      expect(this).toBe(transport);
    },
    /** @param {bigint} counter */
    sendShutdownAck(counter) {
      expect(this).toBe(transport);
      calls.push([counter]);
    },
    dispose() {
      expect(this).toBe(transport);
    },
  };
  const addon = {
    openPhase1Transport() {
      expect(this).toBe(addon);
      return transport;
    },
  };
  const admitted = openPhase1Transport(addon);
  expect(admitted.poll().map((event) => event.type)).toEqual([
    "hello",
    "shutdown-request",
    "protocol-error",
    "eof",
  ]);
  expect(admitted.status().closeOnExec).toBe(true);
  admitted.sendHelloAck();
  admitted.sendHeartbeat(5n, 6n);
  admitted.sendShutdownAck(7n);
  admitted.dispose();
  expect(calls).toEqual([[5n, 6n], [7n]]);
});

test("phase-1 rejects malformed responses and preserves native exception diagnostic fields", () => {
  const failure = Object.assign(new Error("claimed"), { code: "ERR_NATIVE_HELPER_CLAIMED" });
  const addon = {
    openPhase1Transport() {
      throw failure;
    },
  };
  try {
    openPhase1Transport(addon);
    throw new Error("Expected native claim rejection");
  } catch (error) {
    expect(error).toBe(failure);
  }
  expect(nativeErrorProperty(failure, "code")).toBe("ERR_NATIVE_HELPER_CLAIMED");
  expect(nativeErrorProperty(undefined, "stack")).toBeUndefined();
  const admitted = openPhase1Transport({
    openPhase1Transport() {
      return {
        poll() {
          return [{ type: "hello", session: "1", generation: 2n, helperPid: 100 }];
        },
        status() {
          return { closeOnExec: true };
        },
      };
    },
  });
  expect(() => admitted.poll()).toThrow();
  expect(() => admitted.status()).toThrow();
});
