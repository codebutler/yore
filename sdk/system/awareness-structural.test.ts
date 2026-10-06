import { expect, test } from "bun:test";

// The shell wires awareness to its signals (shell/awareness.ts).
const awarenessSource = await Bun.file(new URL("../../shell/awareness.ts", import.meta.url)).text();
const inputSource = await Bun.file(new URL("../platform/input.ts", import.meta.url)).text();
const windowSystemSource = await Bun.file(
  new URL("./windows/internal/desktop-window-system.ts", import.meta.url),
).text();

test("awareness consumes semantic shell capabilities", () => {
  expect(awarenessSource).toContain("desktopWindowSystem().modalityState().modalOpen");
  expect(awarenessSource).toContain("onAwarenessActivity");
  expect(awarenessSource).not.toMatch(
    /document\.(querySelector|addEventListener|removeEventListener)/,
  );
});

test("awareness activity capability owns the exact shell event set", () => {
  expect(inputSource).toContain("export function onAwarenessActivity");
  expect(inputSource).toContain('"pointerdown", "keydown", "wheel", "touchstart"');
});

test("shared window system owns modality policy state", () => {
  expect(windowSystemSource).toContain("modalityState()");
  expect(windowSystemSource).toContain("modalPolicyCount");
  expect(windowSystemSource).toContain("sheetPolicyCount");
});
