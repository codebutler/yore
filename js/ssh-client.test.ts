import { describe, expect, test } from "bun:test";
import { createSshReadQueue, parseSshArgv } from "./ssh-client.ts";

describe("parseSshArgv", () => {
  test("user@host", () => {
    expect(parseSshArgv(["ssh", "eric@10.0.2.2"])).toEqual({
      user: "eric",
      host: "10.0.2.2",
      port: 22,
      password: "",
    });
  });

  test("host only defaults user", () => {
    expect(parseSshArgv(["ssh", "gateway"])).toEqual({
      user: "user",
      host: "gateway",
      port: 22,
      password: "",
    });
  });

  test("-p PORT", () => {
    expect(parseSshArgv(["ssh", "-p", "2222", "u@h"])).toEqual({
      user: "u",
      host: "h",
      port: 2222,
      password: "",
    });
  });

  test("usage on missing host", () => {
    expect(parseSshArgv(["ssh"])).toBeNull();
    expect(parseSshArgv(["ssh", "-h"])).toBeNull();
    expect(parseSshArgv(["ssh", "a", "b"])).toBeNull();
  });
});

describe("createSshReadQueue", () => {
  test("keeps byte order and resolves a pending reader", async () => {
    const queue = createSshReadQueue();
    const pending = queue.read();
    queue.feed(new Uint8Array([1, 2]));
    queue.feed(new Uint8Array([3]));
    expect(await pending).toEqual(new Uint8Array([1, 2]));
    expect(await queue.read()).toEqual(new Uint8Array([3]));
  });

  test("turns EOF into a null read", async () => {
    const queue = createSshReadQueue();
    const pending = queue.read();
    queue.eof();
    expect(await pending).toBeNull();
    expect(await queue.read()).toBeNull();
  });
});
