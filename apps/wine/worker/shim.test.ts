import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const shim = readFileSync(new URL("./shim.ts", import.meta.url), "utf8");
const platform = readFileSync(
  new URL("../../../sdk/platform/renderer/dom/vendors/wine-worker-shim-host.ts", import.meta.url),
  "utf8",
);

test("Wine worker shim delegates compatibility installation to the platform", () => {
  expect(shim).toContain("installWineWorkerShim");
  expect(shim).not.toMatch(/document|window|AudioContext|OffscreenCanvas|createElement/);
  expect(shim).not.toMatch(/@ts-nocheck|\bunknown\b|:\s*object\b/);
  expect(platform).toContain("installWineWorkerShim");
  expect(platform).toContain("audioContextClass: WineAudioContextClass");
});
