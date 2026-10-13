import { expect, test } from "bun:test";
import { rendererDomViolation } from "./check-renderer-dom-imports.mjs";

const DOM = "sdk/platform/renderer/dom/window.ts";

test("sdk/system, sdk/net, sdk/lib and shell may not import the DOM renderer", () => {
  expect(rendererDomViolation("sdk/system/dialog.ts", DOM)).toBe(
    "sdk/system must not import the DOM renderer",
  );
  expect(rendererDomViolation("sdk/net/socket.ts", DOM)).toBe(
    "sdk/net must not import the DOM renderer",
  );
  expect(rendererDomViolation("sdk/lib/toy-shell.ts", DOM)).toBe(
    "sdk/lib must not import the DOM renderer",
  );
  expect(rendererDomViolation("shell/taskbar/index.ts", DOM)).toBe(
    "shell must not import the DOM renderer",
  );
});

test("renderer-neutral platform code and the renderer itself are not this gate's", () => {
  expect(rendererDomViolation("sdk/system/dialog.ts", "sdk/platform/renderer/types.ts")).toBe(null);
  expect(
    rendererDomViolation("sdk/system/dialog.ts", "sdk/platform/renderer/dom-bootstrap.ts"),
  ).toBe(null);
  expect(rendererDomViolation("sdk/platform/renderer/skia-renderer.ts", DOM)).toBe(null);
  expect(rendererDomViolation("sdk/gui/toolkit.ts", DOM)).toBe(null);
  expect(rendererDomViolation("apps/text/view.ts", DOM)).toBe(null);
});
