import { afterAll, beforeAll, expect, test } from "bun:test";
import type { openBrowserWorkerWebGL } from "./browser-webgl-worker.ts";

// The module checks `surface instanceof OffscreenCanvas` at call time, so the
// fake only has to exist before the first call; install it before the import.
const asked: string[] = [];
let webgl2Available = true;

class FakeOffscreenCanvas {
  width = 1;
  height = 1;
  addEventListener() {}
  removeEventListener() {}
  getContext(kind: string) {
    asked.push(kind);
    if (kind === "webgl2" && !webgl2Available) return null;
    return { isContextLost: () => false };
  }
}

const g = globalThis as { OffscreenCanvas?: unknown };
const original = g.OffscreenCanvas;
let open: typeof openBrowserWorkerWebGL;

beforeAll(async () => {
  g.OffscreenCanvas = FakeOffscreenCanvas;
  ({ openBrowserWorkerWebGL: open } = await import("./browser-webgl-worker.ts"));
});

afterAll(() => {
  if (original === undefined) delete g.OffscreenCanvas;
  else g.OffscreenCanvas = original;
});

test("version 2 asks for webgl2", () => {
  asked.length = 0;
  webgl2Available = true;
  const view = open(new FakeOffscreenCanvas(), {}, { version: 2 });
  expect(asked).toEqual(["webgl2"]);
  expect(view?.version).toBe(2);
});

test("default stays webgl", () => {
  asked.length = 0;
  const view = open(new FakeOffscreenCanvas(), {});
  expect(asked).toEqual(["webgl"]);
  expect(view?.version === undefined || view.version === 1).toBe(true);
});

test("webgl2 unavailable is null", () => {
  asked.length = 0;
  webgl2Available = false;
  expect(open(new FakeOffscreenCanvas(), {}, { version: 2 })).toBeNull();
  expect(asked).toEqual(["webgl2"]);
});
