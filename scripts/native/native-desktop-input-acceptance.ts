import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import type { WidgetNode, WidgetId } from "../../sdk/gui/widget-kernel.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { Rect } from "../../sdk/platform/renderer/types.ts";

export interface NativeDesktopAcceptancePoint {
  readonly name: "first-7" | "second-8" | "second-9" | "second-wheel";
  readonly x: number;
  readonly y: number;
  readonly window: 0 | 1;
  readonly label?: "7" | "8" | "9";
}

export interface NativeDesktopInputRootEvidence {
  readonly point: NativeDesktopAcceptancePoint["name"];
  readonly rootId: WidgetId | null;
  readonly snapshotCurrent: boolean;
  readonly rootCurrent: boolean;
  readonly frameCurrent: boolean;
  readonly visible: boolean;
  readonly rect: Rect | null;
}

// Private coordinates for the accepted two-Calculator desktop fixture. They
// are deliberately absent from the generic host/session policy.
export const NATIVE_DESKTOP_ACCEPTANCE_POINTS: readonly NativeDesktopAcceptancePoint[] =
  Object.freeze([
    Object.freeze({ name: "first-7", x: 50, y: 151, window: 0, label: "7" }),
    Object.freeze({ name: "second-8", x: 558, y: 151, window: 1, label: "8" }),
    Object.freeze({ name: "second-9", x: 620, y: 151, window: 1, label: "9" }),
    Object.freeze({ name: "second-wheel", x: 600, y: 70, window: 1 }),
  ]);

function descendants(root: WidgetNode): readonly WidgetNode[] {
  const values: WidgetNode[] = [];
  const visit = (node: WidgetNode) => {
    values.push(node);
    for (const child of node.childNodes) visit(child);
  };
  visit(root);
  return values;
}

function contains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

function requiredNode(window: Window, predicate: (node: WidgetNode) => boolean, detail: string) {
  const matches = descendants(window).filter(predicate);
  if (matches.length !== 1)
    throw new Error(
      `Native desktop acceptance expected one ${detail}, received ${String(matches.length)}`,
    );
  return requiredFixtureValue(matches[0], "Expected fixture value: matches[0]");
}

export interface NativeDesktopCalcAcceptanceState {
  readonly displays: readonly [string, string];
  readonly controls: readonly Readonly<{
    point: NativeDesktopAcceptancePoint["name"];
    windowId: WidgetId;
    controlId: WidgetId;
    rect: Rect;
  }>[];
  readonly routes: readonly NativeDesktopInputRootEvidence[];
}

export interface NativeDesktopCatalogFixtureCheckpointState {
  readonly stage: 1 | 2 | 4;
  readonly semanticState: 1 | 2 | 3;
}

export function inspectNativeDesktopCalcDisplays(
  windows: readonly Window[],
): readonly [string, string] {
  if (windows.length !== 2)
    throw new Error(
      `Native desktop acceptance expected two windows, received ${String(windows.length)}`,
    );
  const ordered = [...windows].sort((left, right) => left.measure().left - right.measure().left);
  return Object.freeze(
    ordered.map((window) =>
      String(
        widgetKernel(
          requiredNode(
            window,
            (node) => widgetKernel(node).state.semantics.label === "Calculator display",
            "Calculator display",
          ),
        ).state.content.text,
      ),
    ) as [string, string],
  );
}

/** Closed fixture-only semantic checkpoint. Ordinary catalog composition
 * never calls this function and no application name enters native policy. */
export function catalogFixtureCheckpointForDisplays(
  displays: readonly [string, string],
): NativeDesktopCatalogFixtureCheckpointState | null {
  if (displays[0] === "7" && displays[1] === "0")
    return Object.freeze({ stage: 1, semanticState: 1 });
  if (displays[0] === "7" && displays[1] === "8")
    return Object.freeze({ stage: 2, semanticState: 2 });
  if (displays[0] === "7" && displays[1] === "89")
    return Object.freeze({ stage: 4, semanticState: 3 });
  return null;
}

export function inspectNativeDesktopCalcAcceptance(
  windows: readonly Window[],
  routes: readonly NativeDesktopInputRootEvidence[],
): NativeDesktopCalcAcceptanceState {
  const ordered = [...windows].sort((left, right) => left.measure().left - right.measure().left);
  const displays = inspectNativeDesktopCalcDisplays(ordered);
  const controls = NATIVE_DESKTOP_ACCEPTANCE_POINTS.filter(
    (point): point is NativeDesktopAcceptancePoint & { label: "7" | "8" | "9" } =>
      point.label !== undefined,
  ).map((point) => {
    const window = requiredFixtureValue(
      ordered[point.window],
      "Expected fixture value: ordered[point.window]",
    );
    const control = requiredNode(
      window,
      (node) => node.kind === "button" && widgetKernel(node).state.semantics.label === point.label,
      `Calculator ${point.label} button`,
    );
    const rect = control.measure();
    if (!contains(rect, point.x, point.y))
      throw new Error(`Native desktop acceptance point ${point.name} left its measured control`);
    return Object.freeze({ point: point.name, windowId: window.id, controlId: control.id, rect });
  });
  if (routes.length !== NATIVE_DESKTOP_ACCEPTANCE_POINTS.length)
    throw new Error("Native desktop acceptance route receipt inventory is incomplete");
  for (const [index, route] of routes.entries()) {
    const point = requiredFixtureValue(
      NATIVE_DESKTOP_ACCEPTANCE_POINTS[index],
      "Expected fixture value: NATIVE_DESKTOP_ACCEPTANCE_POINTS[index]",
    );
    const window = requiredFixtureValue(
      ordered[point.window],
      "Expected fixture value: ordered[point.window]",
    );
    const expectedRootId = windowSystem(window).frameId();
    if (
      route.point !== point.name ||
      route.rootId !== expectedRootId ||
      !route.snapshotCurrent ||
      !route.rootCurrent ||
      !route.frameCurrent ||
      !route.visible ||
      !route.rect ||
      !contains(route.rect, point.x, point.y)
    )
      throw new Error(
        `Native desktop acceptance route receipt failed for ${point.name}: ${JSON.stringify({ point, route, expectedRootId })}`,
      );
  }
  return Object.freeze({
    displays: Object.freeze(displays),
    controls: Object.freeze(controls),
    routes: Object.freeze([...routes]),
  });
}

export function appendNativeDesktopDisplayState(
  history: (readonly [string, string])[],
  displays: readonly [string, string],
): void {
  const previous = history.at(-1);
  if (!previous || previous[0] !== displays[0] || previous[1] !== displays[1])
    history.push(Object.freeze([...displays]));
}

export function verifyNativeDesktopInputAcceptance(
  history: readonly (readonly [string, string])[],
): void {
  const expected = [
    ["0", "0"],
    ["7", "0"],
    ["7", "8"],
    ["7", "89"],
  ];
  if (JSON.stringify(history) !== JSON.stringify(expected))
    throw new Error(`Native desktop input display history mismatch: ${JSON.stringify(history)}`);
}
