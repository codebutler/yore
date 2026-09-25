import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("./dosbox-worker.ts", import.meta.url), "utf8");

test("DOSBox worker delegates SDL compatibility to the platform host", () => {
  expect(worker).toContain("installDosboxWorkerHost");
  expect(worker).toContain("host.dispatchInput(m)");
  expect(worker).not.toMatch(/self\.(document|window|screen|AudioContext|Audio)/);
  expect(worker).not.toMatch(
    /makeDomTarget|stubCanvas|makeFakeAudioContext|inject(Mouse|Key)|querySelector|createElement|createElementNS|getBoundingClientRect|classList|matchMedia/,
  );
  expect(worker).not.toContain("new OffscreenCanvas");
});
