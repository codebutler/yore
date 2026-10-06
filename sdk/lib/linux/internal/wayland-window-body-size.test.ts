import { expect, test } from "bun:test";
import type { Window } from "../../../gui/toolkit.ts";
import { windowHandle } from "../../../platform/renderer/dom/window.ts";
import { registerSemanticWindow } from "../../../system/windows/internal/semantic-window.ts";
import { setWaylandWindowBodySize } from "./wayland-window-body-size.ts";

function handleFixture() {
  let connected = true;
  const handle = windowHandle({
    get isConnected() {
      return connected;
    },
  });
  return { handle, disconnect: () => (connected = false) };
}

function semanticFixture(onSize?: () => void) {
  const calls: string[] = [];
  let lifecycle: "mounted" | "disposed" = "mounted";
  const window = {
    get lifecycle() {
      return lifecycle;
    },
    setBodySize(width: number, height: number) {
      calls.push(`${width}x${height}`);
      onSize?.();
      return window;
    },
  } as Window;
  return { window, calls, dispose: () => (lifecycle = "disposed" as const) };
}

test("Wayland body size reaches the exact connected semantic owner", () => {
  const { handle } = handleFixture();
  const semantic = semanticFixture();
  registerSemanticWindow(semantic.window, handle);
  expect(setWaylandWindowBodySize(handle, 320, 240)).toBe(true);
  expect(semantic.calls).toEqual(["320x240"]);
});

test("Wayland body size rejects synchronous semantic rebind and disconnect", () => {
  const reboundHandle = handleFixture();
  const replacement = semanticFixture();
  const rebound = semanticFixture(() =>
    registerSemanticWindow(replacement.window, reboundHandle.handle),
  );
  registerSemanticWindow(rebound.window, reboundHandle.handle);
  expect(setWaylandWindowBodySize(reboundHandle.handle, 320, 240)).toBe(false);

  const disconnectedHandle = handleFixture();
  const disconnected = semanticFixture(disconnectedHandle.disconnect);
  registerSemanticWindow(disconnected.window, disconnectedHandle.handle);
  expect(setWaylandWindowBodySize(disconnectedHandle.handle, 320, 240)).toBe(false);

  const disposedHandle = handleFixture();
  let disposed: ReturnType<typeof semanticFixture>;
  disposed = semanticFixture(() => disposed.dispose());
  registerSemanticWindow(disposed.window, disposedHandle.handle);
  expect(setWaylandWindowBodySize(disposedHandle.handle, 320, 240)).toBe(false);
});

test("Wayland body size preserves semantic renderer failures", () => {
  const { handle } = handleFixture();
  const failure = {
    lifecycle: "mounted",
    setBodySize() {
      throw new Error("renderer failed");
    },
  } as Window;
  registerSemanticWindow(failure, handle);
  expect(() => setWaylandWindowBodySize(handle, 320, 240)).toThrow("renderer failed");
});
