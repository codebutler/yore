import { expect, test } from "bun:test";
import { onTestNetwork } from "./yorenet-connection.ts";

test("a desktop under test says that it is not on YoreNet", () => {
  const before = process.env["YORE_NET_TEST_RELAY"];
  try {
    delete process.env["YORE_NET_TEST_RELAY"];
    expect(onTestNetwork()).toBe(false);
    // Also with a slip in the address, which keeps it off YoreNet too.
    for (const relay of ["ws://127.0.0.1:8765/", "a slip"]) {
      process.env["YORE_NET_TEST_RELAY"] = relay;
      expect(onTestNetwork()).toBe(true);
    }
  } finally {
    if (before === undefined) delete process.env["YORE_NET_TEST_RELAY"];
    else process.env["YORE_NET_TEST_RELAY"] = before;
  }
});
