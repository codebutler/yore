import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { transform } from "../../../vendor/sucrase/sucrase.mjs";
import { required } from "../../../sdk/std/testing/required.ts";

const worker = readFileSync(new URL("./v86-worker.ts", import.meta.url), "utf8");
const host = readFileSync(
  new URL("../../../sdk/platform/vendors/v86-worker-host.ts", import.meta.url),
  "utf8",
);

test("v86 worker delegates vendor compatibility and rendering to the platform", () => {
  expect(worker).toContain("installV86WorkerHost");
  expect(worker).toContain("v86Host.createEmulator");
  expect(worker).toContain(".captureFrame(surface)");
  expect(worker).not.toMatch(
    /self\.(document|window|screen|AudioContext|V86)|new OffscreenCanvas|createImageBitmap|importScripts/,
  );
  expect(worker).not.toMatch(
    /fakeEl|wrapCanvas|installShims|rectFor|querySelector|createElement|createElementNS|getBoundingClientRect|classList|matchMedia|addEventListener|removeEventListener|dispatchEvent/,
  );
  expect(worker).not.toContain("@ts-nocheck");
  expect(worker).toContain("let surface: V86CanvasCapability | null");
  expect(worker).not.toMatch(/\b(surface|canvas)\s*:\s*(object|unknown|OffscreenCanvas)\b/);
});

test("v86 host keeps the canvas value opaque and preserves pixel transfer", () => {
  expect(host).toContain("export interface V86CanvasCapability");
  expect(host).not.toMatch(/V86CanvasCapability\s*=\s*OffscreenCanvas/);
  expect(host).not.toMatch(/V86CanvasCapability\s+extends\s+OffscreenCanvas/);
  expect(host).toContain("captureFrame(canvas: V86CanvasCapability)");
  expect(host).toContain("context.getImageData(0, 0, width, height).data");
});

function hostBoundary(namespace: unknown) {
  const controls: { load?: (url: string) => Promise<unknown>; host?: () => unknown } = {};
  const imports: string[] = [];
  const body = worker.slice(
    worker.indexOf("let v86Host:"),
    worker.indexOf("interface V86ProfileConfig"),
  );
  const { code } = transform(body, { transforms: ["typescript"], disableESTransforms: true });
  // oxlint-disable-next-line typescript/no-implied-eval -- Execute the actual classic worker's lazy host boundary with a supplied module result, without booting an engine.
  const run = new Function(
    "loadModule",
    "controls",
    `${code.replace(/\bimport\(/g, "loadModule(")}\ncontrols.load = loadHost; controls.host = () => v86Host;`,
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

test("v86 host loading rejects malformed module namespaces before invocation", async () => {
  for (const namespace of [null, 1, {}, { installV86WorkerHost: 7 }]) {
    const fixture = hostBoundary(namespace);
    const failure = await fixture.load("https://worker.test/").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).toHaveProperty("message", "Missing installV86WorkerHost worker entry point");
  }
});

test("v86 host loading keeps the factory receiver, result and cached Promise", async () => {
  const host = { original: true };
  let calls = 0;
  const fixture = hostBoundary({
    installV86WorkerHost(this: void) {
      expect(this).toBeUndefined();
      calls++;
      return host;
    },
  });
  const first = fixture.load("https://worker.test/");
  const second = fixture.load("https://other.test/");
  expect(second).toBe(first);
  await first;
  expect(required(fixture.host, "fixture observes admitted host")()).toBe(host);
  expect(calls).toBe(1);
  expect(fixture.imports).toEqual(["https://worker.test/"]);
});

test("v86 host factory failures retain their original identity and cached rejection", async () => {
  const failure = new Error("original factory failure");
  const fixture = hostBoundary({
    installV86WorkerHost() {
      throw failure;
    },
  });
  const first = fixture.load("https://worker.test/");
  expect(fixture.load("https://other.test/")).toBe(first);
  expect(await first.catch((error: unknown) => error)).toBe(failure);
});
