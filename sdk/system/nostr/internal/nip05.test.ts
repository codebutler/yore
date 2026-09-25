import { test, expect, beforeEach } from "bun:test";
import { clearNip05Cache, parseNip05, verifyNip05 } from "./nip05.ts";

beforeEach(() => {
  clearNip05Cache();
});

test("parseNip05 accepts name@domain", () => {
  expect(parseNip05("alice@example.com")).toEqual({ name: "alice", domain: "example.com" });
  expect(parseNip05("_@example.com")).toEqual({ name: "_", domain: "example.com" });
  expect(parseNip05("nope")).toBeNull();
});

test("verifyNip05 rejects malformed address", async () => {
  expect(await verifyNip05("a".repeat(64), "not-an-address")).toBe("failed");
  expect(await verifyNip05("short", "alice@example.com")).toBe("failed");
});
