import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { setPersistentValueStore } from "../../../platform/renderer/persistent-storage.ts";
import { ColorPicker } from "./color-picker.ts";
import {
  COLOR_PICKER_PALETTE,
  COLOR_PICKER_THEME_TOKENS,
  ColorPickerPanel,
  normalizeColorHex,
  recentColors,
  resolveThemeColors,
  type ColorChange,
} from "./color-picker-panel.ts";

/** A throwaway in-memory store so recents never leak between tests. */
function memoryStore(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  setPersistentValueStore({
    read: (key) => map.get(key) ?? null,
    write: (key, value) => {
      map.set(key, value);
      return true;
    },
  });
  return map;
}

function panel(value = "#112233") {
  memoryStore();
  const { environment } = recordingEnvironment();
  const changes: ColorChange[] = [];
  const widget = new ColorPickerPanel({ value, environment }).onChange((change) =>
    changes.push(change),
  );
  return { widget, changes, environment };
}

test("normalizeColorHex is the one door into the value contract", () => {
  expect(normalizeColorHex("#ABCDEF")).toBe("#abcdef");
  expect(normalizeColorHex("abcdef")).toBe("#abcdef");
  expect(normalizeColorHex("  #F00 ")).toBe("#ff0000");
  expect(normalizeColorHex("f00")).toBe("#ff0000");
  expect(normalizeColorHex("#ff00")).toBeNull();
  expect(normalizeColorHex("rgb(1,2,3)")).toBeNull();
  expect(normalizeColorHex("")).toBeNull();
});

test("the panel round-trips its opening value and previews a roving cursor", () => {
  const { widget, changes } = panel("#ff0000");

  expect(widget.initialValue).toBe("#ff0000");
  expect(widget.currentValue()).toBe("#ff0000");
  expect(widget.settled).toBe(false);

  widget.moveFocus("right");
  expect(changes).toEqual([{ value: COLOR_PICKER_PALETTE[0], phase: "preview" }]);
  expect(widget.currentValue()).toBe(COLOR_PICKER_PALETTE[0]);

  widget.moveFocus("right");
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[1], phase: "preview" });

  // Down moves a whole row inside the 8-wide palette group.
  widget.moveFocus("down");
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[9], phase: "preview" });

  widget.moveFocus("up");
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[1], phase: "preview" });

  // Nothing provisional has been recorded yet.
  expect(widget.settled).toBe(false);
  expect(changes.every((change) => change.phase === "preview")).toBe(true);
});

test("grid navigation clamps at the edges and crosses into the theme group", () => {
  const { widget, changes, environment } = panel();
  const themeColors = resolveThemeColors(environment);

  widget.moveFocus("left"); // first press seeds the cursor at 0
  widget.moveFocus("left"); // already at the first entry
  expect(changes).toHaveLength(1);

  // Walk to the last palette row, then step down into the theme row.
  for (let row = 0; row < 4; row++) widget.moveFocus("down");
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[32], phase: "preview" });
  widget.moveFocus("down");
  expect(changes.at(-1)).toEqual({ value: themeColors[0], phase: "preview" });

  // …and back up lands in the last palette row, same column.
  widget.moveFocus("up");
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[32], phase: "preview" });
});

test("a theme swatch commits the hex the live palette resolves", () => {
  const { widget, changes, environment } = panel();
  const themeColors = resolveThemeColors(environment);

  expect(themeColors).toHaveLength(COLOR_PICKER_THEME_TOKENS.length);
  for (const hex of themeColors) expect(normalizeColorHex(hex)).toBe(hex);

  // Step to the first theme entry and commit it.
  widget.moveFocus("down");
  for (let row = 0; row < 4; row++) widget.moveFocus("down");
  widget.moveFocus("down");
  widget.activateFocus();

  expect(changes.at(-1)).toEqual({ value: themeColors[0], phase: "commit" });
  expect(widget.settled).toBe(true);
});

test("commit settles once and records a recent; cancel restores the opening value", () => {
  const store = memoryStore();
  const { environment } = recordingEnvironment();
  const committed: ColorChange[] = [];
  const first = new ColorPickerPanel({
    value: "#000000",
    environment,
    transaction: "once",
  }).onChange((change) => committed.push(change));

  first.moveFocus("right");
  first.moveFocus("right");
  first.activateFocus();
  expect(committed.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[1], phase: "commit" });
  expect(store.get("yore-color-picker.recents")).toBe(COLOR_PICKER_PALETTE[1]);

  // A settled panel reports nothing further — no double commit, no late cancel.
  const after = committed.length;
  first.activateFocus();
  first.cancel();
  expect(committed).toHaveLength(after);

  // A fresh panel offers that colour under Recent.
  expect(recentColors()).toEqual([COLOR_PICKER_PALETTE[1]]);

  const cancelled: ColorChange[] = [];
  const second = new ColorPickerPanel({ value: "#abcdef", environment }).onChange((change) =>
    cancelled.push(change),
  );
  second.moveFocus("right");
  expect(second.currentValue()).toBe(COLOR_PICKER_PALETTE[0]);
  second.cancel();
  expect(cancelled.at(-1)).toEqual({ value: "#abcdef", phase: "cancel" });
  expect(second.currentValue()).toBe("#abcdef");
  expect(second.settled).toBe(true);
});

test("an unmounted panel does not take keys", () => {
  const { widget, changes, environment } = panel();
  environment.services.keyboard.dispatch(keySample("Escape"));
  environment.services.keyboard.dispatch(keySample("ArrowRight"));
  expect(changes).toHaveLength(0);
  expect(widget.settled).toBe(false);
});

test("cancel restores the hex field so Enter does not recommit it", () => {
  const { widget, changes } = panel("#112233");
  widget.moveFocus("right");
  widget.cancel();
  widget.activateFocus();
  expect(changes.at(-1)).toEqual({ value: "#112233", phase: "commit" });
});

test("a docked panel commits again and keeps keyboard inside the body", () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const changes: ColorChange[] = [];
  const widget = new ColorPickerPanel({ value: "#112233", environment }).onChange((change) =>
    changes.push(change),
  );
  environment.mount(widget);
  environment.services.keyboard.dispatch(keySample("ArrowRight"));
  expect(changes).toHaveLength(0);
  const swatch = firstKind(widget, "button");
  renderer.mounts[0]!.inputs.observeFocus({ id: swatch.id, focused: true });
  environment.services.keyboard.dispatch(keySample("ArrowRight"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[0], phase: "preview" });
  environment.services.keyboard.dispatch(keySample("Enter"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[0], phase: "commit" });
  environment.services.keyboard.dispatch(keySample("ArrowRight"));
  environment.services.keyboard.dispatch(keySample("Enter"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[1], phase: "commit" });
  environment.services.keyboard.dispatch(keySample("ArrowRight"));
  environment.services.keyboard.dispatch(keySample("Escape"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[1], phase: "cancel" });
  expect(widget.currentValue()).toBe(COLOR_PICKER_PALETTE[1]);

  widget.dispose();
  const settled = changes.length;
  environment.services.keyboard.dispatch(keySample("ArrowRight"));
  expect(changes).toHaveLength(settled);
});

test("disposing an open trigger closes the popover and drops a late mount", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const trigger = new ColorPicker("#00ff00");
  environment.mount(trigger);
  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  expect(trigger.isOpen()).toBe(true);
  const unmounts = renderer.unmounts.length;
  trigger.dispose();
  expect(trigger.isOpen()).toBe(false);
  expect(renderer.unmounts.length).toBeGreaterThan(unmounts);
});

test("the trigger paints its value, opens a panel, and closes on a settled change", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const changes: ColorChange[] = [];
  const trigger = new ColorPicker("#00ff00").onChange((change) => changes.push(change));
  environment.mount(trigger);

  expect(trigger.getValue()).toBe("#00ff00");
  expect(trigger.snapshot().state.paint.background).toEqual({ rgb: [0, 255, 0], opacity: 1 });
  expect(trigger.isOpen()).toBe(false);

  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  expect(trigger.isOpen()).toBe(true);
  expect(trigger.snapshot().state.semantics.expanded).toBe(true);

  environment.services.keyboard.dispatch(keySample("ArrowRight"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[0], phase: "preview" });
  // A preview must not move the trigger's own value — that is what `commit` is.
  expect(trigger.getValue()).toBe("#00ff00");

  environment.services.keyboard.dispatch(keySample("Enter"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[0], phase: "commit" });
  expect(trigger.getValue()).toBe(COLOR_PICKER_PALETTE[0]);
  expect(trigger.isOpen()).toBe(false);
  expect(trigger.snapshot().state.semantics.expanded).toBe(false);

  // The keyboard handler is gone with the panel.
  const settled = changes.length;
  environment.services.keyboard.dispatch(keySample("ArrowRight"));
  expect(changes).toHaveLength(settled);
});

test("a press on the trigger falls through so the trigger's own click closes it", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const trigger = new ColorPicker("#123456");
  environment.mount(trigger);

  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  expect(trigger.isOpen()).toBe(true);

  // An outside press ON THE TRIGGER must not dismiss: the click that follows
  // on pointer-up is the toggle, and a dismissal here would make it reopen.
  renderer.emit({
    type: "outside-press",
    id: popoverId(renderer),
    clientX: 5,
    clientY: 5,
    targetWidgets: [trigger.id],
  });
  expect(trigger.isOpen()).toBe(true);

  // A press anywhere else still dismisses.
  renderer.emit({
    type: "outside-press",
    id: popoverId(renderer),
    clientX: 500,
    clientY: 500,
    targetWidgets: [],
  });
  expect(trigger.isOpen()).toBe(false);
});

/** The popover mounts as its own root; its id is the last one the host saw. */
function popoverId(renderer: { mounts: Array<{ root: { id: number } }> }) {
  return renderer.mounts[renderer.mounts.length - 1].root.id;
}

test("closing the swatch cancels a live preview before the panel is torn down", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const changes: ColorChange[] = [];
  let openDuringCancel = false;
  const trigger = new ColorPicker("#123456").onChange((change) => {
    changes.push(change);
    if (change.phase === "cancel") openDuringCancel = trigger.isOpen();
  });
  environment.mount(trigger);
  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  environment.services.keyboard.dispatch(keySample("ArrowDown"));
  expect(changes.at(-1)?.phase).toBe("preview");

  trigger.close();
  expect(changes.at(-1)).toEqual({ value: "#123456", phase: "cancel" });
  // The report has to land while the panel is still the open gesture. Tearing
  // it down first drops the cancel on a disposed body.
  expect(openDuringCancel).toBe(true);
  expect(trigger.getValue()).toBe("#123456");
  expect(trigger.isOpen()).toBe(false);
});

test("disposing an open trigger cancels a live preview", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const changes: ColorChange[] = [];
  let openDuringCancel = false;
  const trigger = new ColorPicker("#123456").onChange((change) => {
    changes.push(change);
    if (change.phase === "cancel") openDuringCancel = trigger.isOpen();
  });
  environment.mount(trigger);
  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  environment.services.keyboard.dispatch(keySample("ArrowDown"));
  expect(changes.at(-1)?.phase).toBe("preview");

  trigger.dispose();
  expect(changes.at(-1)).toEqual({ value: "#123456", phase: "cancel" });
  expect(openDuringCancel).toBe(true);
  expect(trigger.isOpen()).toBe(false);
});

test("Escape cancels the trigger's gesture back to the value it opened with", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const changes: ColorChange[] = [];
  const trigger = new ColorPicker("#123456").onChange((change) => changes.push(change));
  environment.mount(trigger);

  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  environment.services.keyboard.dispatch(keySample("ArrowDown"));
  expect(changes.at(-1)?.phase).toBe("preview");

  environment.services.keyboard.dispatch(keySample("Escape"));
  expect(changes.at(-1)).toEqual({ value: "#123456", phase: "cancel" });
  expect(trigger.getValue()).toBe("#123456");
  expect(trigger.isOpen()).toBe(false);
});

test("arrow keys inside the hex field belong to the caret, not the grid", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const changes: ColorChange[] = [];
  const trigger = new ColorPicker("#123456").onChange((change) => changes.push(change));
  environment.mount(trigger);
  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });

  environment.services.keyboard.dispatch({ ...keySample("ArrowRight"), inText: true });
  expect(changes).toHaveLength(0);

  // Enter still commits from the field.
  environment.services.keyboard.dispatch({ ...keySample("Enter"), inText: true });
  expect(changes.at(-1)).toEqual({ value: "#123456", phase: "commit" });
});

/** The popover measures itself to place itself; the recording renderer answers
 *  commands from a primed queue, so hand it one rect per open. */
function primeMeasure(renderer: { commandResults: unknown[] }): void {
  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 160, bottom: 180, width: 160, height: 180 },
  });
}

interface KindNode {
  readonly kind: string;
  readonly id: number;
  readonly childNodes: readonly KindNode[];
}

function firstKind(node: KindNode, kind: string): KindNode {
  if (node.kind === kind) return node;
  for (const child of node.childNodes) {
    const found = firstKind(child, kind);
    if (found) return found;
  }
  throw new Error(`no ${kind}`);
}

function keySample(key: string) {
  return {
    kind: "down" as const,
    key,
    code: key,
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
  };
}
