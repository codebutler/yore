import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test, spyOn } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { ColorPicker, Button, Text } from "../../sdk/gui/toolkit.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { createRect, newDoc } from "./model.ts";
import {
  createPanelsView,
  type BurstDoc,
  type BurstObj,
  type BurstPanelsCallbacks,
} from "./panels.ts";

function callbacks(
  obj: BurstObj,
  doc: BurstDoc,
  over: Partial<BurstPanelsCallbacks> = {},
): BurstPanelsCallbacks {
  const noop = (): undefined => {};
  return {
    onSelect: noop,
    addLayer: noop,
    deleteLayer: noop,
    toggleLayerVisible: noop,
    toggleLayerLocked: noop,
    activateLayer: noop,
    beginEdit: noop,
    preview: noop,
    endEdit: noop,
    // Model the production transaction's mutation targets and ignored result.
    commit: (fn) => {
      fn(obj);
    },
    commitDoc: (fn) => {
      fn(doc);
    },
    commitMany: (fn) => {
      fn([obj], doc);
    },
    saveStyle: noop,
    applyStyle: noop,
    booleanOp: noop,
    createSymbol: noop,
    placeInstance: noop,
    deleteSymbol: noop,
    editSymbol: noop,
    exportSlice: noop,
    deleteSlice: noop,
    ...over,
  };
}

function findPicker(node: WidgetNode, value: string): ColorPicker | null {
  if (node instanceof ColorPicker && node.getValue().toString() === value) return node;
  for (const child of node.childNodes) {
    const found = findPicker(child, value);
    if (found) return found;
  }
  return null;
}

test("rebuilding properties during a color preview restores the pre-gesture color", async () => {
  const map = new Map<string, string>();
  const releaseStorage = bindTestStorage(map);
  try {
    const doc = newDoc();
    const rect = createRect(doc, 0, 0, 10, 10);
    doc.layers[0].objects.push(rect);
    const fill = rect.fill;
    if (!fill || fill.type !== "solid") throw new Error("expected a solid fill");
    const original = fill.color;

    let began = 0;
    let ended = 0;
    const view = createPanelsView(
      callbacks(rect, doc, {
        beginEdit: () => {
          began += 1;
        },
        endEdit: () => {
          ended += 1;
        },
      }),
    );
    const { environment, renderer, keyboard } = recordingEnvironment();
    environment.mount(view.props);
    view.renderProps([rect as BurstObj], doc);

    const picker = findPicker(view.props, original);
    expect(picker).not.toBeNull();
    renderer.commandResults.push({
      type: "rect",
      rect: { left: 0, top: 0, right: 160, bottom: 180, width: 160, height: 180 },
    });
    await requiredFixtureValue(
      picker,
      "rebuilding properties during a color preview restores the pre-gesture color requires picker",
    ).open({ left: 0, top: 0, right: 44, bottom: 22 });
    keyboard.dispatch({
      kind: "down",
      key: "ArrowDown",
      code: "ArrowDown",
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault: () => {},
      consume: () => {},
    });
    expect(fill.color).not.toBe(original);

    view.renderProps([rect as BurstObj], doc);

    expect(fill.color).toBe(original);
    expect(began).toBe(0);
    expect(ended).toBe(0);
  } finally {
    releaseStorage();
  }
});

function findButton(node: WidgetNode, text: string): Button | null {
  if (node instanceof Button && node.getText() === text) return node;
  for (const child of node.childNodes) {
    const found = findButton(child, text);
    if (found) return found;
  }
  return null;
}

for (const action of ["style", "slice"] as const) {
  test(`the ${action} callback forwards its native completion to the existing GUI owner`, async () => {
    const releaseStorage = bindTestStorage(new Map<string, string>());
    let finish: (() => void) | null = null;
    const completion = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const complete = requiredFixtureValue<() => void>(finish, "action completion has its resolver");
    const { environment, renderer } = recordingEnvironment();
    const own = spyOn(environment.retirement, "own");
    try {
      const doc = newDoc();
      const rect = createRect(doc, 0, 0, 10, 10);
      doc.layers[0].objects.push(rect);
      doc.slices.push({ id: 8, name: "Thumbnail", x: 0, y: 0, w: 10, h: 10 });
      const view = createPanelsView(
        callbacks(
          rect,
          doc,
          action === "style" ? { saveStyle: () => completion } : { exportSlice: () => completion },
        ),
      );
      environment.mount(view.props);
      view.renderProps(action === "style" ? [rect] : [], doc);
      const target = requiredFixtureValue(
        findButton(view.props, action === "style" ? "Save selection as style…" : "Export PNG"),
        "panel offers its action button",
      );
      const response = renderer.emit({
        type: "press",
        id: target.id,
        button: 0,
        clientX: 1,
        clientY: 1,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
        modifiers: { ctrl: false, meta: false, alt: false, shift: false },
      });
      if (action === "slice") expect(response).toEqual({ type: "consume" });
      expect(own).toHaveBeenCalledWith(completion);
      let settled = false;
      const retiring = environment.retirement.settled().then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      complete();
      await retiring;
      expect(settled).toBe(true);
    } finally {
      complete();
      environment.dispose();
      await environment.retirement.settled();
      own.mockRestore();
      releaseStorage();
    }
  });
}

test("an icon button still consumes a callback's scalar reply", () => {
  const releaseStorage = bindTestStorage(new Map<string, string>());
  const { environment, renderer } = recordingEnvironment();
  try {
    const doc = newDoc();
    const rect = createRect(doc, 0, 0, 10, 10);
    doc.slices.push({ id: 8, name: "Thumbnail", x: 0, y: 0, w: 10, h: 10 });
    let called = 0;
    const view = createPanelsView(
      callbacks(rect, doc, {
        exportSlice: () => {
          called++;
          return { type: "prevent-default" };
        },
      }),
    );
    environment.mount(view.props);
    view.renderProps([], doc);
    const target = requiredFixtureValue(
      findButton(view.props, "Export PNG"),
      "Slices offers Export PNG",
    );
    const response = renderer.emit({
      type: "press",
      id: target.id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      modifiers: { ctrl: false, meta: false, alt: false, shift: false },
    });
    expect(called).toBe(1);
    expect(response).toEqual({ type: "consume" });
  } finally {
    environment.dispose();
    releaseStorage();
  }
});

function findText(node: WidgetNode, text: string): Text | null {
  if (node instanceof Text && node.getText() === text) return node;
  for (const child of node.childNodes) {
    const found = findText(child, text);
    if (found) return found;
  }
  return null;
}

test("Property inspector renders bevel controls, geometry, corner radius and preset styles", () => {
  const releaseStorage = bindTestStorage(new Map<string, string>());
  const { environment } = recordingEnvironment();
  try {
    const doc = newDoc();
    const rect = createRect(doc, 10, 20, 80, 40, 8);
    rect.effects = [{ type: "bevel", mode: "inner", depth: 4, soft: 2, angle: 135 }];
    doc.layers[0].objects.push(rect);
    const view = createPanelsView(callbacks(rect, doc));
    environment.mount(view.props);
    view.renderProps([rect], doc);
    expect(findText(view.props, "Aqua Gel")).not.toBeNull();
    expect(findText(view.props, "Chrome Bevel")).not.toBeNull();
    expect(findButton(view.props, "Disable effect")).not.toBeNull();
  } finally {
    environment.dispose();
    releaseStorage();
  }
});
