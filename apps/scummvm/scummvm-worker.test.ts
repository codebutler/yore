import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { transform } from "../../vendor/sucrase/sucrase.mjs";
import { required } from "../../sdk/std/testing/required.ts";

const worker = readFileSync(new URL("./scummvm-worker.ts", import.meta.url), "utf8");
const host = readFileSync(
  new URL("../../sdk/platform/vendors/scummvm-worker-host.ts", import.meta.url),
  "utf8",
);

test("ScummVM worker delegates vendored host compatibility to the platform", () => {
  expect(worker).toContain("installScummWorkerHost");
  expect(worker).toContain("host.dispatchInput(m)");
  expect(worker).not.toMatch(/self\.(document|window|screen|AudioContext|Audio)/);
  expect(worker).not.toMatch(
    /makeDomTarget|makeFakeAudioContext|inputEvent|querySelector|createElement|createElementNS|getBoundingClientRect|classList|matchMedia|addEventListener/,
  );
  expect(worker).not.toContain("new OffscreenCanvas");
  expect(worker).not.toContain("@ts-nocheck");
  expect(worker).toContain("readonly canvas: ScummCanvasTransfer;");
  expect(worker).not.toMatch(/\bcanvas\s*:\s*(object|unknown|OffscreenCanvas)\b/);
});

test("ScummVM host keeps native compatibility behind an opaque canvas value", () => {
  expect(host).toContain("export interface ScummCanvasCapability");
  expect(host).not.toMatch(/ScummCanvasCapability\s*=\s*OffscreenCanvas/);
  expect(host).not.toMatch(/ScummCanvasCapability\s+extends\s+OffscreenCanvas/);
  expect(host).not.toMatch(/canvas\([^)]*:\s*(object|unknown)/);
  expect(host).toContain(
    'type: "audio", sampleRate: AUDIO_SAMPLE_RATE, bufferSize, channels: planar',
  );
});

function hostBoundary(namespace: unknown) {
  const controls: { load?: (url: string) => Promise<unknown>; host?: () => unknown } = {};
  const imports: string[] = [];
  const body = worker.slice(worker.indexOf("let hostReady:"), worker.indexOf("interface GameSpec"));
  const { code } = transform(body, { transforms: ["typescript"], disableESTransforms: true });
  // oxlint-disable-next-line typescript/no-implied-eval -- Execute the actual classic worker's lazy host boundary with a supplied module result, without booting an engine.
  const run = new Function(
    "loadModule",
    "controls",
    `${code.replace(/\bimport\(/g, "loadModule(")}\ncontrols.load = loadHost; `,
  );
  Reflect.apply(run, undefined, [
    (url: string) => {
      imports.push(url);
      return Promise.resolve(namespace);
    },
    controls,
  ]);
  return {
    load: required(controls.load, "worker installs loadHost"),
    host: controls.host,
    imports,
  };
}

test("ScummVM host loading rejects malformed module namespaces before invocation", async () => {
  for (const namespace of [null, 1, {}, { installScummWorkerHost: 7 }]) {
    const fixture = hostBoundary(namespace);
    const failure = await fixture.load("https://worker.test/").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).toHaveProperty("message", "Missing installScummWorkerHost worker entry point");
  }
});

test("ScummVM host loading keeps the factory receiver, result and cached Promise", async () => {
  const host = { original: true };
  let calls = 0;
  const fixture = hostBoundary({
    installScummWorkerHost(this: void) {
      expect(this).toBeUndefined();
      calls++;
      return host;
    },
  });
  const first = fixture.load("https://worker.test/");
  const second = fixture.load("https://other.test/");
  expect(second).toBe(first);
  expect(await first).toBe(host);
  expect(calls).toBe(1);
  expect(fixture.imports).toEqual([
    "https://worker.test/sdk/platform/vendors/scummvm-worker-host.ts",
  ]);
});

test("ScummVM host factory failures retain their original identity and cached rejection", async () => {
  const failure = new Error("original factory failure");
  const fixture = hostBoundary({
    installScummWorkerHost() {
      throw failure;
    },
  });
  const first = fixture.load("https://worker.test/");
  expect(fixture.load("https://other.test/")).toBe(first);
  expect(await first.catch((error: unknown) => error)).toBe(failure);
});
