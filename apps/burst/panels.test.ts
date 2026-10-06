import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { ColorPicker } from "../../sdk/gui/toolkit.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { createRect, newDoc } from "./model.ts";
import {
  createPanelsView,
  type BurstDoc,
  type BurstObj,
  type BurstPanelsCallbacks,
} from "./panels.ts";

function callbacks(over: Partial<BurstPanelsCallbacks> = {}): BurstPanelsCallbacks {
  const noop = () => {};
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
    commit: (fn) => fn({} as BurstObj),
    commitDoc: (fn) => fn({} as BurstDoc),
    commitMany: (fn) => fn([], {} as BurstDoc),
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

function findPicker(node: { childNodes: readonly object[] }, value: string): ColorPicker | null {
  if (node instanceof ColorPicker && node.getValue().toString() === value) return node;
  for (const child of node.childNodes) {
    const found = findPicker(child as { childNodes: readonly object[] }, value);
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
      callbacks({
        beginEdit: () => {
          began += 1;
        },
        endEdit: () => {
          ended += 1;
        },
      }),
    );
    const { environment, renderer } = recordingEnvironment();
    environment.mount(view.props);
    view.renderProps([rect as BurstObj], doc as BurstDoc);

    const picker = findPicker(view.props, original);
    expect(picker).not.toBeNull();
    renderer.commandResults.push({
      type: "rect",
      rect: { left: 0, top: 0, right: 160, bottom: 180, width: 160, height: 180 },
    });
    await picker!.open({ left: 0, top: 0, right: 44, bottom: 22 });
    environment.services.keyboard.dispatch({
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

    view.renderProps([rect as BurstObj], doc as BurstDoc);

    expect(fill.color).toBe(original);
    expect(began).toBe(0);
    expect(ended).toBe(0);
  } finally {
    releaseStorage();
  }
});
