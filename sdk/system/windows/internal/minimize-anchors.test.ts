import { expect, test } from "bun:test";
import type { Widget, Window } from "../../../gui/toolkit.ts";
import {
  minimizeAnchorRect,
  publishTrayAnchor,
  publishWindowAnchor,
  setWindowTrayAnchor,
} from "./minimize-anchors.ts";

function anchor(left: number, width: number, lifecycle = "mounted"): Widget {
  return {
    lifecycle,
    measure: () => ({ left, top: 700, right: left + width, bottom: 728, width, height: 28 }),
  } as unknown as Widget;
}
const win = () => ({}) as Window;

test("a window minimizes to its task button, else its tray icon, else nowhere", () => {
  const trayWindow = win();
  expect(minimizeAnchorRect(trayWindow)).toBeNull();
  setWindowTrayAnchor(trayWindow, "tray-app");
  expect(minimizeAnchorRect(trayWindow)).toBeNull();
  const releaseTray = publishTrayAnchor("tray-app", anchor(900, 18));
  expect(minimizeAnchorRect(trayWindow)).toEqual({ left: 900, top: 700, width: 18, height: 28 });
  const releaseButton = publishWindowAnchor(trayWindow, anchor(40, 160));
  expect(minimizeAnchorRect(trayWindow)?.left).toBe(40);
  releaseButton();
  expect(minimizeAnchorRect(trayWindow)?.left).toBe(900);
  releaseTray();
  expect(minimizeAnchorRect(trayWindow)).toBeNull();
});

test("a collapsed or unmounted anchor is passed over, and a stale release changes nothing", () => {
  const calc = win();
  const release = publishWindowAnchor(calc, anchor(40, 0));
  expect(minimizeAnchorRect(calc)).toBeNull();
  const releaseNext = publishWindowAnchor(calc, anchor(40, 160, "disposed"));
  expect(minimizeAnchorRect(calc)).toBeNull();
  const releaseLive = publishWindowAnchor(calc, anchor(50, 160));
  release();
  releaseNext();
  expect(minimizeAnchorRect(calc)?.left).toBe(50);
  releaseLive();
  expect(minimizeAnchorRect(calc)).toBeNull();
});
