import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { afterEach, expect, test } from "bun:test";
import {
  recordingEnvironment as bareEnvironment,
  recordingWindowHost,
} from "../../test-environment.ts";
import { memoryWidgetState } from "../host-services.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { Color } from "../../../std/color.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { ColorPicker } from "./color-picker.ts";
import {
  COLOR_PICKER_PALETTE,
  COLOR_PICKER_THEME_TOKENS,
  ColorPickerPanel,
  recentColors,
  resolveColorHex,
  type ColorChange,
} from "./color-picker-panel.ts";
import {
  accentColor,
  buttonColor,
  colorPaint,
  dangerColor,
  foregroundColor,
  hexColor,
  inputColor,
  rgbColor,
  transparentColor,
  windowColor,
} from "./widget.ts";

/** A change as text — `Color.toString()` — so expectations read as colours. */
interface Seen {
  readonly value: string;
  readonly phase: ColorChange["phase"];
}
const seen = (change: ColorChange): Seen => ({
  value: change.value.toString(),
  phase: change.phase,
});

/** A throwaway in-memory store so recents never leak between tests: every
 *  environment a test makes keeps its widget state there. */
let store = new Map<string, string>();

function memoryStore(seed: Record<string, string> = {}) {
  store = new Map(Object.entries(seed));
  return store;
}

function recordingEnvironment(width?: number, reducedMotion?: boolean) {
  return bareEnvironment(width, reducedMotion, {
    host: { windows: recordingWindowHost().host, widgetState: memoryWidgetState(store) },
  });
}

/** Every piece of text under `node`, in tree order. */
function walkText(node: WidgetNode): string[] {
  const out: string[] = [];
  const visit = (n: WidgetNode) => {
    const text = widgetKernel(n).state.content.text;
    if (typeof text === "string") out.push(text);
    n.childNodes.forEach(visit);
  };
  visit(node);
  return out;
}

/** The recents another environment over the same store offers. */
const recents = () => recentColors(recordingEnvironment().environment);

function panel(value = "#112233") {
  memoryStore();
  const { environment, keyboard } = recordingEnvironment();
  const changes: Seen[] = [];
  const widget = new ColorPickerPanel({
    value: requiredFixtureValue(
      Color.parse(value),
      "sdk/gui/internal/widgets/color-picker.test.ts requires Color.parse(value)",
    ),
    environment,
  }).onChange((change) => changes.push(seen(change)));
  return { widget, changes, environment, keyboard };
}

afterEach(() => {
  store = new Map();
});

const text = (color: Color) => color.toString();

test("the panel round-trips its opening value and previews a roving cursor", () => {
  const { widget, changes } = panel("#ff0000");

  expect(text(widget.initialValue)).toBe("#ff0000");
  expect(text(widget.currentValue())).toBe("#ff0000");
  expect(widget.settled).toBe(false);

  widget.moveFocus("right");
  expect(changes).toEqual([{ value: COLOR_PICKER_PALETTE[0], phase: "preview" }]);
  expect(text(widget.currentValue())).toBe(COLOR_PICKER_PALETTE[0]);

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
  const { widget, changes } = panel();

  widget.moveFocus("left"); // first press seeds the cursor at 0
  widget.moveFocus("left"); // already at the first entry
  expect(changes).toHaveLength(1);

  // Walk to the last palette row, then step down into the theme row.
  for (let row = 0; row < 4; row++) widget.moveFocus("down");
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[32], phase: "preview" });
  widget.moveFocus("down");
  expect(changes.at(-1)).toEqual({ value: "accent", phase: "preview" });

  // …and back up lands in the last palette row, same column.
  widget.moveFocus("up");
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[32], phase: "preview" });
});

test("a theme swatch commits its token, never the hex it paints today", () => {
  const { widget, changes, environment } = panel();

  // Step to the first theme entry and commit it.
  widget.moveFocus("down");
  for (let row = 0; row < 4; row++) widget.moveFocus("down");
  widget.moveFocus("down");
  widget.activateFocus();

  expect(changes.at(-1)).toEqual({ value: "accent", phase: "commit" });
  expect(widget.currentValue().isTheme).toBe(true);
  expect(widget.settled).toBe(true);
  // Only a format that cannot hold the token resolves it — to the live palette.
  expect(resolveColorHex(widget.currentValue(), environment)).toMatch(/^#[0-9a-f]{6}$/);
  // Theme colours are never recents: the Theme row already offers them.
  expect(recents()).toEqual([]);
});

test("theme selection and graphical opacity commit as one colour", () => {
  const { widget, changes } = panel();
  widget.moveFocus("down");
  for (let row = 0; row < 5; row++) widget.moveFocus("down");
  widget.setOpacity(80);
  expect(changes.at(-1)).toEqual({ value: "accent@0.8", phase: "preview" });
  widget.activateFocus();
  expect(changes.at(-1)).toEqual({ value: "accent@0.8", phase: "commit" });
  expect(recents()).toEqual([]);
});

test("a palette swatch and light/dark split keep the chosen opacity", () => {
  const { widget, changes } = panel("accent@0.8");
  const firstColor = requiredFixtureValue(COLOR_PICKER_PALETTE[0], "first palette color");
  widget.moveFocus("right");
  expect(changes.at(-1)).toEqual({ value: `${firstColor}@0.8`, phase: "preview" });
  widget.setSplit(true);
  expect(widget.currentValue().opacity).toBe(0.8);
  widget.setSplit(false);
  expect(widget.currentValue().opacity).toBe(0.8);
  widget.setOpacity(120);
  expect(widget.currentValue().opacity).toBe(1);
});

test("the theme row paints each token, so its swatches follow the theme", () => {
  expect(COLOR_PICKER_THEME_TOKENS.map((entry) => entry.token)).toEqual([
    "accent",
    "foreground",
    "background",
    "window",
    "button",
    "input",
    "success",
    "warning",
    "danger",
    "share",
  ]);
  expect(COLOR_PICKER_THEME_TOKENS[0].color.equals(Color.accent)).toBe(true);
  expect(COLOR_PICKER_THEME_TOKENS[3].color.equals(Color.window)).toBe(true);
});

test("colorPaint keeps tokens and pairs for the renderer to resolve", () => {
  expect(colorPaint(Color.accent)).toEqual({ token: "accent", opacity: 1 });
  expect(colorPaint(Color.foreground, 0.5)).toEqual({ token: "foreground", opacity: 0.5 });
  expect(colorPaint(Color.window)).toEqual({ token: "window" });
  expect(colorPaint(Color.hex("#010203"))).toEqual({ rgb: [1, 2, 3], opacity: 1 });
  expect(colorPaint(Color.adaptive("#010203", "#0a0b0c"), 0.5)).toEqual({
    light: { rgb: [1, 2, 3], opacity: 0.5 },
    dark: { rgb: [10, 11, 12], opacity: 0.5 },
  });
});

test("resolveColorHex reads the environment's accent and mode", () => {
  memoryStore();
  const { environment } = recordingEnvironment();
  const [r, g, b] = themePalette("light").accent.rgb;
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  expect(resolveColorHex(Color.accent, environment)).toBe(`#${hex(r)}${hex(g)}${hex(b)}`);
  expect(resolveColorHex(Color.adaptive("#111111", "#eeeeee"), environment)).toBe("#111111");
});

test("splitting edits one half at a time and commits the pair", () => {
  const { widget, changes } = panel("#112233");
  const firstColor = requiredFixtureValue(COLOR_PICKER_PALETTE[0], "first palette color");
  const secondColor = requiredFixtureValue(COLOR_PICKER_PALETTE[1], "second palette color");
  widget.setSplit(true);
  expect(widget.isSplit()).toBe(true);
  // The recording environment is in light mode, so light is the half edited.
  expect(widget.activeHalf()).toBe("light");
  // Equal halves until one is edited.
  expect(changes.at(-1)).toEqual({ value: "#112233", phase: "preview" });

  // A palette swatch sets the active half and only previews.
  widget.moveFocus("right");
  expect(changes.at(-1)).toEqual({ value: `${firstColor}/#112233`, phase: "preview" });
  widget.editHalf("dark");
  widget.moveFocus("right");
  expect(changes.at(-1)).toEqual({
    value: `${firstColor}/${secondColor}`,
    phase: "preview",
  });
  expect(widget.settled).toBe(false);

  widget.activateFocus();
  expect(changes.at(-1)).toEqual({
    value: `${firstColor}/${secondColor}`,
    phase: "commit",
  });
  expect(widget.currentValue().isAdaptive).toBe(true);
  expect(recents().map(text)).toEqual([`${firstColor}/${secondColor}`]);
});

test("an adaptive colour opens split; unsplitting keeps the active half", () => {
  const { widget, changes } = panel("#336699/#88aadd");
  expect(widget.isSplit()).toBe(true);
  widget.editHalf("dark");
  widget.setSplit(false);
  expect(changes.at(-1)).toEqual({ value: "#88aadd", phase: "preview" });
  widget.cancel();
  expect(changes.at(-1)).toEqual({ value: "#336699/#88aadd", phase: "cancel" });
  expect(widget.isSplit()).toBe(true);
});

test("splitting a theme colour seeds both halves from what it paints now", () => {
  const { widget, changes, environment } = panel("accent");
  widget.setSplit(true);
  const now = resolveColorHex(Color.accent, environment);
  expect(changes.at(-1)).toEqual({ value: now, phase: "preview" });
  // A theme swatch replaces the whole colour and ends the split.
  widget.moveFocus("down");
  for (let row = 0; row < 5; row++) widget.moveFocus("down");
  expect(changes.at(-1)).toEqual({ value: "accent", phase: "preview" });
  expect(widget.isSplit()).toBe(false);
});

test("commit settles once and records a recent; cancel restores the opening value", () => {
  const values = memoryStore();
  const { environment } = recordingEnvironment();
  const committed: Seen[] = [];
  const first = new ColorPickerPanel({
    value: Color.hex("#000000"),
    environment,
    transaction: "once",
  }).onChange((change) => committed.push(seen(change)));

  first.moveFocus("right");
  first.moveFocus("right");
  first.activateFocus();
  expect(committed.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[1], phase: "commit" });
  expect([...values]).toEqual([["yore-color-picker.recents", COLOR_PICKER_PALETTE[1]]]);

  // A settled panel reports nothing further — no double commit, no late cancel.
  const after = committed.length;
  first.activateFocus();
  first.cancel();
  expect(committed).toHaveLength(after);

  // A fresh panel offers that colour under Recent.
  expect(recents().map(text)).toEqual([COLOR_PICKER_PALETTE[1]]);

  const cancelled: Seen[] = [];
  const second = new ColorPickerPanel({ value: Color.hex("#abcdef"), environment }).onChange(
    (change) => cancelled.push(seen(change)),
  );
  second.moveFocus("right");
  expect(text(second.currentValue())).toBe(COLOR_PICKER_PALETTE[0]);
  second.cancel();
  expect(cancelled.at(-1)).toEqual({ value: "#abcdef", phase: "cancel" });
  expect(text(second.currentValue())).toBe("#abcdef");
  expect(second.settled).toBe(true);
});

test("an unmounted panel does not take keys", () => {
  const { keyboard, widget, changes } = panel();
  keyboard.dispatch(keySample("Escape"));
  keyboard.dispatch(keySample("ArrowRight"));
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
  const { keyboard, environment, renderer } = recordingEnvironment();
  const changes: Seen[] = [];
  const widget = new ColorPickerPanel({ value: Color.hex("#112233"), environment }).onChange(
    (change) => changes.push(seen(change)),
  );
  environment.mount(widget);
  keyboard.dispatch(keySample("ArrowRight"));
  expect(changes).toHaveLength(0);
  const swatch = firstKind(widget, "button");
  renderer.mounts[0].inputs.observeFocus({ id: swatch.id, focused: true });
  keyboard.dispatch(keySample("ArrowRight"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[0], phase: "preview" });
  keyboard.dispatch(keySample("Enter"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[0], phase: "commit" });
  keyboard.dispatch(keySample("ArrowRight"));
  keyboard.dispatch(keySample("Enter"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[1], phase: "commit" });
  keyboard.dispatch(keySample("ArrowRight"));
  keyboard.dispatch(keySample("Escape"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[1], phase: "cancel" });
  expect(text(widget.currentValue())).toBe(COLOR_PICKER_PALETTE[1]);

  widget.dispose();
  const settled = changes.length;
  keyboard.dispatch(keySample("ArrowRight"));
  expect(changes).toHaveLength(settled);
});

test("disposing an open trigger closes the popover and drops a late mount", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const trigger = new ColorPicker(Color.hex("#00ff00"));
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
  const { keyboard, environment, renderer } = recordingEnvironment();
  const changes: Seen[] = [];
  const trigger = new ColorPicker(Color.hex("#00ff00")).onChange((change) =>
    changes.push(seen(change)),
  );
  environment.mount(trigger);

  expect(text(trigger.getValue())).toBe("#00ff00");
  expect(widgetKernel(trigger).snapshot().state.paint.background).toEqual({
    rgb: [0, 255, 0],
    opacity: 1,
  });
  expect(trigger.isOpen()).toBe(false);

  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  expect(trigger.isOpen()).toBe(true);
  expect(widgetKernel(trigger).snapshot().state.semantics.expanded).toBe(true);

  keyboard.dispatch(keySample("ArrowRight"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[0], phase: "preview" });
  // A preview must not move the trigger's own value — that is what `commit` is.
  expect(text(trigger.getValue())).toBe("#00ff00");

  keyboard.dispatch(keySample("Enter"));
  expect(changes.at(-1)).toEqual({ value: COLOR_PICKER_PALETTE[0], phase: "commit" });
  expect(text(trigger.getValue())).toBe(COLOR_PICKER_PALETTE[0]);
  expect(trigger.isOpen()).toBe(false);
  expect(widgetKernel(trigger).snapshot().state.semantics.expanded).toBe(false);

  // The keyboard handler is gone with the panel.
  const settled = changes.length;
  keyboard.dispatch(keySample("ArrowRight"));
  expect(changes).toHaveLength(settled);
});

test("a press on the trigger falls through so the trigger's own click closes it", async () => {
  memoryStore();
  const { environment, renderer } = recordingEnvironment();
  const trigger = new ColorPicker(Color.hex("#123456"));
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
  const { keyboard, environment, renderer } = recordingEnvironment();
  const changes: Seen[] = [];
  let openDuringCancel = false;
  const trigger = new ColorPicker(Color.hex("#123456")).onChange((change) => {
    changes.push(seen(change));
    if (change.phase === "cancel") openDuringCancel = trigger.isOpen();
  });
  environment.mount(trigger);
  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  keyboard.dispatch(keySample("ArrowDown"));
  expect(changes.at(-1)?.phase).toBe("preview");

  trigger.close();
  expect(changes.at(-1)).toEqual({ value: "#123456", phase: "cancel" });
  // The report has to land while the panel is still the open gesture. Tearing
  // it down first drops the cancel on a disposed body.
  expect(openDuringCancel).toBe(true);
  expect(text(trigger.getValue())).toBe("#123456");
  expect(trigger.isOpen()).toBe(false);
});

test("disposing an open trigger cancels a live preview", async () => {
  memoryStore();
  const { keyboard, environment, renderer } = recordingEnvironment();
  const changes: Seen[] = [];
  let openDuringCancel = false;
  const trigger = new ColorPicker(Color.hex("#123456")).onChange((change) => {
    changes.push(seen(change));
    if (change.phase === "cancel") openDuringCancel = trigger.isOpen();
  });
  environment.mount(trigger);
  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  keyboard.dispatch(keySample("ArrowDown"));
  expect(changes.at(-1)?.phase).toBe("preview");

  trigger.dispose();
  expect(changes.at(-1)).toEqual({ value: "#123456", phase: "cancel" });
  expect(openDuringCancel).toBe(true);
  expect(trigger.isOpen()).toBe(false);
});

test("Escape cancels the trigger's gesture back to the value it opened with", async () => {
  memoryStore();
  const { keyboard, environment, renderer } = recordingEnvironment();
  const changes: Seen[] = [];
  const trigger = new ColorPicker(Color.hex("#123456")).onChange((change) =>
    changes.push(seen(change)),
  );
  environment.mount(trigger);

  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });
  keyboard.dispatch(keySample("ArrowDown"));
  expect(changes.at(-1)?.phase).toBe("preview");

  keyboard.dispatch(keySample("Escape"));
  expect(changes.at(-1)).toEqual({ value: "#123456", phase: "cancel" });
  expect(text(trigger.getValue())).toBe("#123456");
  expect(trigger.isOpen()).toBe(false);
});

test("arrow keys inside the hex field belong to the caret, not the grid", async () => {
  memoryStore();
  const { keyboard, environment, renderer } = recordingEnvironment();
  const changes: Seen[] = [];
  const trigger = new ColorPicker(Color.hex("#123456")).onChange((change) =>
    changes.push(seen(change)),
  );
  environment.mount(trigger);
  primeMeasure(renderer);
  await trigger.open({ left: 0, top: 0, right: 30, bottom: 22 });

  keyboard.dispatch({ ...keySample("ArrowRight"), inText: true });
  expect(changes).toHaveLength(0);

  // Enter still commits from the field.
  keyboard.dispatch({ ...keySample("Enter"), inText: true });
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
    return found;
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

test("the palette helpers are Colors that paint exactly the old renderer values", () => {
  // ~1,700 call sites kept their helper calls when the helpers started
  // answering a Color (G1.6a): each must lower to the same paint as before.
  expect(colorPaint(accentColor(0.5))).toEqual({ token: "accent", opacity: 0.5 });
  expect(colorPaint(foregroundColor())).toEqual({ token: "foreground", opacity: 1 });
  expect(colorPaint(dangerColor(0.2))).toEqual({ token: "danger", opacity: 0.2 });
  expect(colorPaint(windowColor())).toEqual({ token: "window" });
  expect(colorPaint(buttonColor())).toEqual({ token: "button" });
  expect(colorPaint(inputColor())).toEqual({ token: "input" });
  expect(colorPaint(transparentColor())).toEqual({ rgb: [0, 0, 0], opacity: 0 });
  expect(colorPaint(rgbColor(12, 34, 56, 0.25))).toEqual({ rgb: [12, 34, 56], opacity: 0.25 });
  expect(colorPaint(hexColor("#abc", 0.3))).toEqual({ rgb: [170, 187, 204], opacity: 0.3 });
  // A translucent surface token is the surface mixed toward transparent.
  expect(colorPaint(windowColor().withOpacity(0.5))).toEqual({
    mix: [{ token: "window" }, { rgb: [0, 0, 0], opacity: 0 }],
    ratio: 0.5,
  });
  // colorPaint's own opacity scales the colour's.
  expect(colorPaint(accentColor(0.5), 0.5)).toEqual({ token: "accent", opacity: 0.25 });
});

test("fixed RGB pickers resolve theme swatches and cannot create adaptive pairs", () => {
  memoryStore();
  const { environment } = recordingEnvironment();
  const widget = new ColorPickerPanel({ value: Color.accent, environment, fixed: true });
  const expected = resolveColorHex(Color.accent, environment);
  expect(widget.initialValue.toString()).toBe(expected);
  widget.setSplit(true);
  expect(widget.isSplit()).toBe(false);
  for (let i = 0; i <= COLOR_PICKER_PALETTE.length; i++) widget.moveFocus("right");
  widget.activateFocus();
  expect(widget.currentValue().toString()).toBe(expected);
  expect(widget.currentValue().isTheme).toBe(false);
  expect(widget.currentValue().isAdaptive).toBe(false);
});

test("recents are kept where the panel is: none without a store, and nothing thrown", () => {
  const bare = bareEnvironment(320, true, { host: null });
  const panel = new ColorPickerPanel({
    value: Color.hex("#000000"),
    environment: bare.environment,
  });
  panel.moveFocus("right");
  expect(() => {
    panel.activateFocus();
  }).not.toThrow();
  expect(recentColors(bare.environment)).toEqual([]);
  expect(store.size).toBe(0);
  bare.environment.dispose();
});

test("a panel built with no environment offers the recents of the one it is shown in", () => {
  memoryStore({ "yore-color-picker.recents": "#123456" });
  const { environment, renderer } = recordingEnvironment();
  const panel = new ColorPickerPanel({ value: Color.hex("#000000") });
  const captions = () => walkText(panel).filter((label) => label === "Recent");
  expect(captions()).toEqual([]);
  widgetKernel(panel).mount(renderer, "root", environment);
  expect(captions()).toEqual(["Recent"]);
});
