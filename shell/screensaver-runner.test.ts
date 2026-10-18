import { expect, test } from "bun:test";

const runner = await Bun.file(new URL("./screensaver-runner.ts", import.meta.url)).text();
const input = await Bun.file(new URL("../sdk/platform/input.ts", import.meta.url)).text();
const focus = await Bun.file(
  new URL("../sdk/gui/internal/focus-restore.ts", import.meta.url),
).text();
const shell = await Bun.file(new URL("../sdk/platform/shell-state.ts", import.meta.url)).text();
const browserShell = await Bun.file(
  new URL("../sdk/platform/browser-shell-state.ts", import.meta.url),
).text();
const ledger = await Bun.file(new URL("../scripts/check-sharedjs-dom.mjs", import.meta.url)).text();
// The screensaver policy is handed its runner at boot; the shell's boot wires
// the keyboard broker into that runner.
const orchestrator = await Bun.file(new URL("./boot.ts", import.meta.url)).text();
const shellKeyboard = await Bun.file(new URL("../sdk/system/keyboard.ts", import.meta.url)).text();
const keyboardContract = await Bun.file(
  new URL("../sdk/platform/keyboard.ts", import.meta.url),
).text();

test("screensaver runner uses semantic takeover capabilities", () => {
  expect(runner).toContain("onScreensaverPointerActivity");
  expect(runner).toContain("onContextMenuShield");
  expect(runner).toContain("keyboard: KeyboardBroker");
  expect(runner).toContain("run.keyboardShield.acquire(keyboard");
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

test("screensaver receives the shell broker explicitly without a pending global adapter", () => {
  expect(orchestrator).toContain('import { pushHandler } from "../sdk/system/keyboard.ts"');
  expect(orchestrator).toContain("keyboard: pushHandler");
  expect(orchestrator).not.toContain("bootstrap-ui");
  expect(runner).toContain("run.keyboardShield.acquire(keyboard, dismissSaverFromKeyboard)");
  expect(runner).toContain("receipt.release();");
  expect(runner).toContain("run.keyboardShieldOwner === setup");
  expect(runner).toContain("run.keyboardShieldReceipt === receipt");
  expect(runner).toContain("run.keyboardShieldReceipt !== shieldReceipt");
  expect(runner.indexOf("run.keyboardShield.acquire")).toBeLessThan(
    runner.indexOf("run.active = true"),
  );
  expect(runner).not.toContain("pushKeyboardHandler");
  expect(shellKeyboard).not.toContain("registerKeyboardBroker");
  expect(shellKeyboard).not.toContain("bootstrap-ui");
  expect(keyboardContract).not.toContain("registerKeyboardBroker");
  expect(keyboardContract).not.toContain("pushKeyboardHandler");
  expect(keyboardContract).not.toContain("resetKeyboardBrokerForTest");
});

test("platform owns the saver input and shell state; focus restore is semantic", () => {
  expect(input).toContain("export function onScreensaverPointerActivity");
  expect(input).toContain("export function onContextMenuShield");
  expect(focus).toContain("export function captureFocus");
  expect(focus).toContain("export function restoreFocus");
  // A logical owner token, never a native element.
  expect(focus).not.toContain("activeElement");
  expect(focus).not.toContain("HTMLElement");
  expect(shell).toContain("export function setSaverShellState");
  expect(shell).toContain("shellStateHost?.setSaverMode(active)");
  expect(browserShell).toContain("setScreenHostSaverMode");
  expect(shell).toContain("export function requestStartMenuClose");
});

test("screensaver runner is removed from the shared DOM debt ledger", () => {
  expect(ledger).not.toContain('"shell/screensaver-runner.ts"');
});
