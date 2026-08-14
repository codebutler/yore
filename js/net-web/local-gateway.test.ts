import { describe, expect, test } from "bun:test";
import {
  LOCAL_FILE_LABEL,
  isSameLocalOrigin,
  matchLocalFileHost,
  vfsPathFromRequestPath,
} from "./local-gateway-host.ts";

const ZONES = ["yore.internal", "buzz.internal"];

describe("matchLocalFileHost", () => {
  test("matches local.<zone>", () => {
    expect(matchLocalFileHost("local.yore.internal", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("local.yore.internal:80", ZONES)).toBe("yore.internal");
    expect(matchLocalFileHost("LOCAL.YORE.INTERNAL", ZONES)).toBe("yore.internal");
  });

  test("rejects peer hosts and unknown zones", () => {
    expect(matchLocalFileHost("alice-abcd.efgh.yore.internal", ZONES)).toBeNull();
    expect(matchLocalFileHost("local.other.internal", ZONES)).toBeNull();
    expect(matchLocalFileHost(undefined, ZONES)).toBeNull();
  });

  test("label constant is local", () => {
    expect(LOCAL_FILE_LABEL).toBe("local");
  });
});

describe("vfsPathFromRequestPath", () => {
  test("normalizes and decodes", () => {
    expect(vfsPathFromRequestPath("/Home/Sites/index.md")).toBe("/Home/Sites/index.md");
    expect(vfsPathFromRequestPath("Home/x")).toBe("/Home/x");
    expect(vfsPathFromRequestPath("/Home/%20x")).toBe("/Home/ x");
  });

  test("resolves .. by popping the preceding segment (not a subtree jail — see isSameLocalOrigin for the real access boundary)", () => {
    expect(vfsPathFromRequestPath("/Home/../Etc/passwd")).toBe("/Etc/passwd");
    expect(vfsPathFromRequestPath("/Home/foo/../../Etc")).toBe("/Etc");
    expect(vfsPathFromRequestPath("/../Home")).toBe("/Home");
  });
});

describe("isSameLocalOrigin", () => {
  const HOST = "local.yore.internal";

  test("allows an absent header (top-level navigation, address-bar entry)", () => {
    expect(isSameLocalOrigin(HOST, undefined)).toBe(true);
    expect(isSameLocalOrigin(HOST, "")).toBe(true);
  });

  test("allows a header naming this same origin", () => {
    expect(isSameLocalOrigin(HOST, "http://local.yore.internal")).toBe(true);
    expect(isSameLocalOrigin(HOST, "http://local.yore.internal/some/page")).toBe(true);
    expect(isSameLocalOrigin(HOST, "http://LOCAL.YORE.INTERNAL:80/x")).toBe(true);
  });

  test("rejects a header naming a different origin", () => {
    expect(isSameLocalOrigin(HOST, "https://evil.example.com/")).toBe(false);
    expect(isSameLocalOrigin(HOST, "http://alice-abcd.efgh.yore.internal/")).toBe(false);
  });

  test("rejects a malformed header", () => {
    expect(isSameLocalOrigin(HOST, "not a url")).toBe(false);
  });
});
