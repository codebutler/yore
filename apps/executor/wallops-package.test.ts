import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const wallops = readFileSync(
  new URL("../../vendor/executor/apps/Wallops.bin", import.meta.url),
).toString("latin1");

describe("bundled Wallops package", () => {
  test("defaults to the local Buzz IRC proxy", () => {
    expect(wallops.includes("10.0.2.1\0")).toBe(true);
    expect(wallops.includes("irc.libera.chat\0")).toBe(false);
  });
});
