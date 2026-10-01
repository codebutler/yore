import { describe, expect, test } from "bun:test";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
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

function node(
  id: string,
  kind: string,
  label: string | undefined,
  text: string,
  bounds: Rect,
  children: readonly WidgetNode[] = [],
): WidgetNode {
  return {
    id,
    kind,
    state: { semantics: { label }, content: { text } },
    childNodes: children,
    measure: () => bounds,
  } as unknown as WidgetNode;
}

function calcWindow(
  id: string,
  left: number,
  display: string,
  labels: readonly [string, Rect][],
): Window {
  const window = node(id, "application-window", undefined, "", rect(left, 20, left + 384, 564), [
    node(
      `${id}-display`,
      "label",
      "Calculator display",
      display,
      rect(left + 10, 60, left + 190, 100),
    ),
    ...labels.map(([label, bounds]) => node(`${id}-${label}`, "button", label, label, bounds)),
  ]) as unknown as Window;
  Object.assign(window, { frameId: () => window.id });
  return window;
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
      rootId: point.window === 0 ? first.id : second.id,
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
    expect(() => verifyNativeDesktopInputAcceptance(history)).not.toThrow();
    expect(() => verifyNativeDesktopInputAcceptance([...history, ["7", "899"]])).toThrow(
      "display history mismatch",
    );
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
      rootId: point.window === 0 ? first.id : second.id,
      snapshotCurrent: true,
      rootCurrent: true,
      frameCurrent: index !== 2,
      visible: true,
      rect: point.window === 0 ? first.measure() : second.measure(),
    }));
    expect(() => inspectNativeDesktopCalcAcceptance([first, second], routes)).toThrow("second-9");
  });
});
