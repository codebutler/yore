import { expect, test } from "bun:test";

const runner = await Bun.file(new URL("./screensaver-runner.ts", import.meta.url)).text();
const input = await Bun.file(new URL("../sdk/platform/input.ts", import.meta.url)).text();
const focus = await Bun.file(new URL("../sdk/platform/focus.ts", import.meta.url)).text();
const shell = await Bun.file(new URL("../sdk/platform/shell-state.ts", import.meta.url)).text();
const ledger = await Bun.file(new URL("../scripts/check-sharedjs-dom.mjs", import.meta.url)).text();

test("screensaver runner uses semantic takeover capabilities", () => {
  expect(runner).toContain("onScreensaverPointerActivity");
  expect(runner).toContain("onContextMenuShield");
  expect(runner).toContain("pushKeyboardHandler");
  expect(runner).toContain("captureFocus");
  expect(runner).toContain("restoreFocus");
  expect(runner).toContain("setSaverShellState");
  expect(runner).toContain("requestStartMenuClose");
  expect(runner).not.toMatch(
    /\bdocument\.(querySelector|addEventListener|removeEventListener|dispatchEvent)/,
  );
  expect(runner).not.toMatch(/\bwindow\.(addEventListener|removeEventListener)/);
  expect(runner).not.toContain("CustomEvent");
  expect(runner).not.toContain("classList");
  expect(runner).not.toContain("activeElement");
  expect(runner).not.toContain("PointerEvent");
  expect(runner).not.toContain("HTMLElement");
});

test("platform owns the saver input, focus, and shell state contracts", () => {
  expect(input).toContain("export function onScreensaverPointerActivity");
  expect(input).toContain("export function onContextMenuShield");
  expect(focus).toContain("export function captureFocus");
  expect(focus).toContain("export function restoreFocus");
  expect(shell).toContain("export function setSaverShellState");
  expect(shell).toContain("setScreenHostSaverMode");
  expect(shell).toContain("export function requestStartMenuClose");
});

test("screensaver runner is removed from the shared DOM debt ledger", () => {
  expect(ledger).not.toContain('"shell/screensaver-runner.ts"');
});
