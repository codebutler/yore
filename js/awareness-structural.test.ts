import { expect, test } from "bun:test";

const awarenessSource = await Bun.file(new URL("./awareness.ts", import.meta.url)).text();
const inputSource = await Bun.file(new URL("../sdk/platform/input.ts", import.meta.url)).text();
const dialogHostSource = await Bun.file(
  new URL("../sdk/platform/renderer/dialog-host.ts", import.meta.url),
).text();

test("awareness consumes semantic shell capabilities", () => {
  expect(awarenessSource).toContain("dialogPolicyState");
  expect(awarenessSource).toContain("onAwarenessActivity");
  expect(awarenessSource).not.toMatch(
    /document\.(querySelector|addEventListener|removeEventListener)/,
  );
});

test("awareness activity capability owns the exact shell event set", () => {
  expect(inputSource).toContain("export function onAwarenessActivity");
  expect(inputSource).toContain('"pointerdown", "keydown", "wheel", "touchstart"');
});

test("dialog host exposes typed modality policy state", () => {
  expect(dialogHostSource).toContain("export interface DialogPolicyState");
  expect(dialogHostSource).toContain("export function dialogPolicyState");
  expect(dialogHostSource).toContain("modalPolicyCount");
  expect(dialogHostSource).toContain("sheetPolicyCount");
});
