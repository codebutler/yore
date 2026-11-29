import { describe, expect, test } from "bun:test";
import { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import type { WidgetKind } from "../../sdk/platform/renderer/types.ts";
import type { Rect } from "../../sdk/platform/renderer/types.ts";

import {
  NATIVE_DESKTOP_ACCEPTANCE_POINTS,
  appendNativeDesktopDisplayState,
  catalogFixtureCheckpointForDisplays,
  inspectNativeDesktopCalcAcceptance,
  inspectNativeDesktopCalcDisplays,
  verifyNativeDesktopInputAcceptance,
} from "./native-desktop-input-acceptance.ts";

const rect = (left: number, top: number, right: number, bottom: number): Rect => ({
  left,
  top,
  right,
  bottom,
  width: right - left,
  height: bottom - top,
});

class FixtureNode extends WidgetNode {
  constructor(
    kind: WidgetKind,
    label: string | undefined,
    text: string,
    readonly bounds: Rect,
    children: readonly WidgetNode[] = [],
  ) {
    super(kind);
    this.semantics({ label });
    this.content({ text });
    for (const child of children) this.append(child);
  }
  override measure(): Rect {
    return this.bounds;
  }
}
class FixtureWindow extends Window {
  constructor(
    name: string,
    readonly bounds: Rect,
    children: readonly WidgetNode[],
  ) {
    super({ frame: { name } });
    for (const child of children) this.append(child);
  }
  override measure(): Rect {
    return this.bounds;
  }
}
function calcWindow(
  id: string,
  left: number,
  display: string,
  labels: readonly [string, Rect][],
): Window {
  return new FixtureWindow(id, rect(left, 20, left + 384, 564), [
    new FixtureNode("text", "Calculator display", display, rect(left + 10, 60, left + 190, 100)),
    ...labels.map(([label, bounds]) => new FixtureNode("button", label, label, bounds)),
  ]);
}

describe("native desktop input acceptance", () => {
  test("validates measured controls and exact live root receipts", () => {
    const first = calcWindow("first", 20, "7", [["7", rect(40, 140, 62, 164)]]);
    const second = calcWindow("second", 500, "89", [
      ["8", rect(547, 140, 570, 164)],
      ["9", rect(609, 140, 632, 164)],
    ]);
    const routes = NATIVE_DESKTOP_ACCEPTANCE_POINTS.map((point) => ({
      point: point.name,
      rootId: windowSystem(point.window === 0 ? first : second).frameId(),
      snapshotCurrent: true,
      rootCurrent: true,
      frameCurrent: true,
      visible: true,
      rect: point.window === 0 ? first.measure() : second.measure(),
    }));
    const evidence = inspectNativeDesktopCalcAcceptance([second, first], routes);
    expect(evidence.displays).toEqual(["7", "89"]);
    expect(evidence.controls.map(({ point }) => point)).toEqual([
      "first-7",
      "second-8",
      "second-9",
    ]);
  });

  test("records only semantic display changes and requires no loss-release activation", () => {
    const history: (readonly [string, string])[] = [];
    for (const value of [
      ["0", "0"],
      ["7", "0"],
      ["7", "0"], // release after focus loss does not activate Calculator 8
      ["7", "8"],
      ["7", "8"], // release after geometry loss does not activate Calculator 9
      ["7", "89"],
    ] as const)
      appendNativeDesktopDisplayState(history, value);
    expect(history).toEqual([
      ["0", "0"],
      ["7", "0"],
      ["7", "8"],
      ["7", "89"],
    ]);
    expect(() => {
      verifyNativeDesktopInputAcceptance(history);
    }).not.toThrow();
    expect(() => {
      verifyNativeDesktopInputAcceptance([...history, ["7", "899"]]);
    }).toThrow("display history mismatch");
  });

  test("admits only the three closed semantic checkpoint states", () => {
    const first = calcWindow("first", 20, "7", [["7", rect(40, 140, 62, 164)]]);
    const second = calcWindow("second", 500, "8", [
      ["8", rect(547, 140, 570, 164)],
      ["9", rect(609, 140, 632, 164)],
    ]);
    expect(inspectNativeDesktopCalcDisplays([second, first])).toEqual(["7", "8"]);
    expect(catalogFixtureCheckpointForDisplays(["7", "0"])).toEqual({
      stage: 1,
      semanticState: 1,
    });
    expect(catalogFixtureCheckpointForDisplays(["7", "8"])).toEqual({
      stage: 2,
      semanticState: 2,
    });
    expect(catalogFixtureCheckpointForDisplays(["7", "89"])).toEqual({
      stage: 4,
      semanticState: 3,
    });
    expect(catalogFixtureCheckpointForDisplays(["0", "0"])).toBeNull();
    expect(catalogFixtureCheckpointForDisplays(["7", "899"])).toBeNull();
  });

  test("rejects a stale route receipt independently of display state", () => {
    const first = calcWindow("first", 20, "0", [["7", rect(40, 140, 62, 164)]]);
    const second = calcWindow("second", 500, "0", [
      ["8", rect(547, 140, 570, 164)],
      ["9", rect(589, 140, 612, 164)],
    ]);
    const routes = NATIVE_DESKTOP_ACCEPTANCE_POINTS.map((point, index) => ({
      point: point.name,
      rootId: windowSystem(point.window === 0 ? first : second).frameId(),
      snapshotCurrent: true,
      rootCurrent: true,
      frameCurrent: index !== 2,
      visible: true,
      rect: point.window === 0 ? first.measure() : second.measure(),
    }));
    expect(() => inspectNativeDesktopCalcAcceptance([first, second], routes)).toThrow("second-9");
  });
});
