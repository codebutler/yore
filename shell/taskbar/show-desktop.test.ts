import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "../../sdk/gui/toolkit.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { createShowDesktop } from "./show-desktop-instance.ts";

const source = readFileSync(new URL("./show-desktop-instance.ts", import.meta.url), "utf8");

test("Show Desktop is built on semantic windows and typed motion", () => {
  for (const forbidden of [
    /\bdocument\b/,
    /\bHTMLElement\b/,
    /\bPointerEvent\b/,
    /\bWINDOW_SEL\b/,
    /\bwindowHandle\b/,
    /\bsetFrameTransition\b/,
    /\bsetFrameTransform\b/,
    /\bsettleFrameLayout\b/,
  ]) {
    expect(source).not.toMatch(forbidden);
  }
  expect(source).toContain("listSemanticWindows");
  expect(source).toContain("win.moveTo(left, top, FLOAT_MS)");
  expect(source).toContain("windowSystem(win).onFramePointerEvent(");
});

test("mobile Show Desktop minimizes visible non-sticky windows instead of edge-floating them", () => {
  const renderer = new RecordingRenderer();
  const appWin = new Window({ frame: { name: "Filer", width: 390, height: 760 } });
  const sticky = new Window({ frame: { name: "Sticky", sticky: true, width: 200, height: 200 } });
  const mountedApp = appWin.mount(renderer, "desktop");
  const mountedSticky = sticky.mount(renderer, "desktop");
  windowSystem(appWin).configure({ app: "filer" });
  windowSystem(sticky).configure({ app: "stickies" });
  const minimized: string[] = [];
  const restored: string[] = [];
  const control = createShowDesktop({
    workingArea: () => ({ left: 0, top: 44, right: 390, bottom: 844 }),
    listSemanticWindows: () => [appWin, sticky],
    isMobile: () => true,
    minimizeWindow: (win) => {
      minimized.push(win.name());
      windowSystem(win).applyFrameState({ minimized: true });
    },
    restoreWindow: (win) => {
      restored.push(win.name());
      windowSystem(win).applyFrameState({ minimized: false });
    },
  });
  try {
    const commandCountBefore = renderer.commands.length;
    control.toggle();
    expect(minimized).toEqual(["Filer"]);
    // Must not call floatToEdges / moveTo on mobile.
    expect(renderer.commands.slice(commandCountBefore)).toEqual([]);
    control.toggle();
    expect(restored).toEqual(["Filer"]);
  } finally {
    control.button.dispose();
    mountedApp.dispose();
    mountedSticky.dispose();
  }
});
