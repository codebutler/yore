import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./freeze-watch.ts", import.meta.url), "utf8");
const platform = readFileSync(
  new URL("../../../sdk/platform/vendors/wine-freeze-watch-host.ts", import.meta.url),
  "utf8",
);

test("freeze watch delegates platform diagnostics", () => {
  expect(source).toContain("installWineFreezeWatchHost");
  expect(source).toContain("freezeHost.createProfiler()");
  expect(source).not.toMatch(/globalThis\s+as|localStorage|Profiler\?|new\s+Ctor/);
  expect(source).not.toMatch(/@ts-nocheck|\bunknown\b|:\s*object\b/);
  expect(platform).toContain("profilerAvailable()");
  expect(platform).toContain("flagEnabled(key: string)");
});
