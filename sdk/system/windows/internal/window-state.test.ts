import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { windowHandle } from "../../../platform/renderer/dom/window.ts";
import { registerSemanticWindow } from "./semantic-window.ts";
import { clearWindowAnimationState, windowAnimationState } from "./window-state.ts";

test("browser effects and semantic actions share transient state across policy resets", () => {
  const classes = new Set<string>();
  const element = {
    dataset: {} as Record<string, string>,
    classList: {
      toggle(name: string, enabled: boolean) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
    },
  };
  const frame = windowHandle(element);
  const win = new Window();
  registerSemanticWindow(win, frame);
  frame.setFlags({ animating: true });
  frame.setSnapRegion("left");
  frame.setFlags({ snapped: true });
  expect(windowAnimationState(win)).toMatchObject({ animating: true, snapRegion: "left" });
  expect(element.dataset.animating).toBe("1");
  expect(classes.has("snapped")).toBe(true);
  // DOM attributes are only projections, not a second policy authority.
  element.dataset.animating = "";
  element.dataset.snapRegion = "right";
  expect(frame.flag("animating")).toBe(true);
  expect(frame.snapRegion()).toBe("left");
  clearWindowAnimationState(win);
  expect(frame.flag("animating")).toBe(false);
  expect(frame.flag("snapped")).toBe(false);
  frame.setFlags({ animating: true });
  expect(windowAnimationState(win).animating).toBe(true);
  frame.setSnapRegion("right");
  frame.setFlags({ snapped: false });
  expect(windowAnimationState(win).snapRegion).toBeNull();
  clearWindowAnimationState(win);
  win.dispose();
});
