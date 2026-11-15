import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { CanvasBackingCommittedError } from "../canvas-surface-contract.ts";
import { DomCanvasSurface } from "./canvas-surface.ts";
import { setRemoteDesktopControlActive } from "../../desktop-remote-input.ts";

test("remote control releases DOM pointer lock and refuses new host capture", () => {
  let locked: unknown = null;
  let requests = 0;
  let releases = 0;
  const document = {
    get pointerLockElement() {
      return locked;
    },
    exitPointerLock() {
      releases++;
      locked = null;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const element = {
    style: {},
    ownerDocument: document,
    getRootNode: () => document,
    addEventListener() {},
    removeEventListener() {},
    requestPointerLock() {
      requests++;
      locked = element;
    },
  };
  const surface = new DomCanvasSurface(element as never, {
    profile: "unclaimed",
    fixed: false,
    pixelated: false,
  });
  try {
    surface.command({ type: "request-pointer-lock" });
    expect(requests).toBe(1);
    expect(locked).toBe(element);

    setRemoteDesktopControlActive(true);
    expect(releases).toBe(1);
    expect(locked).toBeNull();
    surface.command({ type: "request-pointer-lock" });
    expect(requests).toBe(1);

    setRemoteDesktopControlActive(false);
    surface.command({ type: "request-pointer-lock" });
    expect(requests).toBe(2);
  } finally {
    surface.dispose();
    setRemoteDesktopControlActive(false);
  }
});

test("DOM Canvas publishes accepted Skia backing before surfacing old cleanup failure", async () => {
  const oldSurface = {
    width: () => 4,
    height: () => 3,
    dispose: () => {
      throw new Error("old presentation cleanup failed");
    },
  };
  const nextSurface = {
    width: () => 8,
    height: () => 6,
    dispose: () => {},
  };
  const surfaces = [oldSurface, nextSurface];
  const backing = {
    width: 0,
    height: 0,
    getContext: () => ({}),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => backing,
  };
  const output = { clearRect: () => {}, drawImage: () => {} };
  const element = {
    width: 4,
    height: 3,
    style: {},
    ownerDocument: document,
    getContext: () => output,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const host = new DomCanvasSurface(
    element as never,
    { profile: "drawing", width: 4, height: 3, fixed: true, pixelated: true },
    undefined,
    undefined,
    undefined,
    () => fixturePromise(() => ({ MakeSWCanvasSurface: () => surfaces.shift() }) as never),
  );
  await host.whenReady();

  expect(() => host.command({ type: "set-backing", width: 8, height: 6 })).toThrow(
    CanvasBackingCommittedError,
  );
  expect([element.width, element.height]).toEqual([8, 6]);
  // Reapplying the committed dimensions must not allocate a third surface.
  expect(() => host.command({ type: "set-backing", width: 8, height: 6 })).not.toThrow();
  expect(surfaces).toHaveLength(0);
  host.dispose();
});
