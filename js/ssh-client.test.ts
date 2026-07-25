import { describe, expect, test } from "bun:test";
import { parseSshArgv } from "./ssh-client.ts";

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
