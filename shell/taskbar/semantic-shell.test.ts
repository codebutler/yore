import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const files = [
  "context-menu.ts",
  "task-buttons.ts",
  "task-buttons-instance.ts",
  "task-preview.ts",
  "window-identity.ts",
];
const root = new URL(".", import.meta.url);

test("taskbar window views use semantic values instead of native window storage", () => {
  for (const file of files) {
    const source = readFileSync(new URL(file, root), "utf8");
    expect(source).not.toMatch(/WindowEl|listWindows|classList|getAttribute|hasAttribute/);
    expect(source).not.toMatch(/MutationObserver|\bdocument\b|matchMedia|HTMLCanvasElement/);
    expect(source).not.toMatch(/requestAnimationFrame|cancelAnimationFrame|:\s*unknown\b/);
  }
  const buttons = readFileSync(new URL("task-buttons-instance.ts", root), "utf8");
  expect(buttons).toContain("listSemanticWindows");
  expect(buttons).toContain("frameState()");
  const preview = readFileSync(new URL("task-preview.ts", root), "utf8");
  expect(preview).toContain("mirrorWindowOnCanvas(thumbnail, windowSystem(win).frameId()");
  expect(preview).toContain("primaryScreen()");
});
