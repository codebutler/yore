import { expect, test } from "bun:test";
import { admitLinuxProbeConsole } from "./probe-console.ts";

test("Linux probe console preserves session receivers, bytes and subscription disposal", () => {
  const writes: Array<string | Uint8Array> = [];
  let emit: ((value: unknown) => void) | undefined;
  let disposed = 0;
  const session = {
    write(bytes: string | Uint8Array) {
      expect(this).toBe(session);
      writes.push(bytes);
    },
    onData(callback: (value: unknown) => void) {
      expect(this).toBe(session);
      emit = callback;
      return () => {
        disposed++;
      };
    },
  };
  const admitted = admitLinuxProbeConsole(session);
  const bytes = new Uint8Array([0, 255, 10]);
  admitted.write(bytes);
  admitted.write("echo ready\n");
  expect(writes[0]).toBe(bytes);
  expect(writes[1]).toBe("echo ready\n");
  const output: Array<string | Uint8Array> = [];
  const stop = admitted.onData((value) => {
    output.push(value);
  });
  if (!emit) throw new Error("Subscription did not install its output callback");
  emit(bytes);
  emit("ready");
  expect(output[0]).toBe(bytes);
  expect(output[1]).toBe("ready");
  expect(() => {
    emit?.({ bytes });
  }).toThrow("non-byte output");
  stop();
  expect(disposed).toBe(1);
});

test("Linux probe console rejects malformed session boundaries and preserves thrown failures", () => {
  expect(() => admitLinuxProbeConsole(null)).toThrow("no console session");
  expect(() => admitLinuxProbeConsole({ write() {} })).toThrow("write/onData");
  const failure = new Error("guest write failure");
  const session = admitLinuxProbeConsole({
    write() {
      throw failure;
    },
    onData() {
      return () => {};
    },
  });
  try {
    session.write("line");
    throw new Error("Expected write failure");
  } catch (error) {
    expect(error).toBe(failure);
  }
  const invalid = admitLinuxProbeConsole({
    write() {
      return Promise.resolve();
    },
    onData() {},
  });
  expect(() => {
    invalid.write("line");
  }).toThrow("returned a value");
  expect(() => {
    invalid.onData(() => {});
  }).toThrow("no disposer");
});
