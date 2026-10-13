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

test("awareness activity capability derives activity from the host stream", () => {
  expect(inputSource).toContain("export function onAwarenessActivity");
  // The physical event set is exercised through the browser adapter in
  // renderer/dom/browser-input.test.ts; shared policy owns the classification.
  expect(inputSource).not.toMatch(/(?:window|document)\.addEventListener\([^)]*handler/);
});

test("shared window system owns modality policy state", () => {
  expect(windowSystemSource).toContain("modalityState()");
  expect(windowSystemSource).toContain("modalPolicyCount");
  expect(windowSystemSource).toContain("sheetPolicyCount");
});
