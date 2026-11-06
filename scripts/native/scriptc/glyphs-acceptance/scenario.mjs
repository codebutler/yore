import { join } from "node:path";
import { nativeState } from "./native-state.mjs";

// These are native SDL envelope values, consumed by the real host decoder.
function input(kind, fields = {}, text = "") {
  const values = Array(16).fill(0);
  values[0] = kind;
  for (const [index, value] of Object.entries(fields)) values[Number(index)] = value;
  return { type: "input", values, text };
}
const wait = (frames = 4) => ({ type: "wait", frames });
function click(rect) {
  if (!rect || rect.width <= 0 || rect.height <= 0)
    throw new Error("Missing scenario input target");
  const fields = { 2: rect.left + rect.width / 2, 3: rect.top + rect.height / 2 };
  return [input(2, fields), input(3, { ...fields, 4: 1 }), input(4, { ...fields, 4: 1 }), wait()];
}
function key(scancode, keycode, modifiers = 0) {
  return [
    input(6, { 6: keycode, 7: scancode, 8: modifiers }),
    input(7, { 6: keycode, 7: scancode, 8: modifiers }),
  ];
}
const clear = () => [...key(4, 97, 8), ...key(42, 8), wait()];
function checkpoint(out, name) {
  return {
    type: "checkpoint",
    image: join(out, `${name}.png`),
    snapshot: join(out, `${name}.json`),
  };
}
const ready = (text) => ({ type: "wait-for-text", text, maxFrames: 120 });

export function toolkitScenario(snapshot, out) {
  const state = nativeState(snapshot);
  return {
    steps: [
      ready("Ready"),
      checkpoint(out, "initial"),
      ...click(state.field?.rect),
      ...clear(),
      input(8, {}, "Accepted native input"),
      wait(8),
      checkpoint(out, "edited"),
      ...click(state.button),
      checkpoint(out, "applied"),
      ...click(state.close),
      wait(40),
      checkpoint(out, "closed"),
    ],
  };
}

export function glyphsFilterScenario(snapshot, out) {
  const state = nativeState(snapshot);
  const category = state.sidebar.find((row) => row.label === "Icons v2");
  const steps = [
    ready("2490 icons"),
    checkpoint(out, "initial"),
    ...click(state.sidebar.find((row) => row.label === "Noun Project")?.rect),
    ready("12 icons"),
    ...click(state.tiles[0]?.rect),
    checkpoint(out, "attribution"),
    ...click(state.tiles[0]?.rect),
    checkpoint(out, "deselected"),
    ...click(state.sidebar.find((row) => row.label === "Dotto Emoji")?.rect),
    ready("418 icons"),
    ...click(state.tiles[0]?.rect),
    checkpoint(out, "emoji"),
    ...click(state.sidebar.find((row) => row.label === "Cursors")?.rect),
    ready("51 icons"),
    checkpoint(out, "cursors"),
    ...click(category?.rect),
    ...click(state.field?.rect),
    input(8, {}, "arrow"),
    wait(12),
    checkpoint(out, "filtered"),
    ...clear(),
    input(8, {}, "zzzz-no-such-glyph"),
    wait(12),
    checkpoint(out, "empty"),
    ...clear(),
    wait(12),
    checkpoint(out, "cleared"),
    ...click(state.tiles[0]?.rect),
    ...key(74, 0x40000000 | 74),
    wait(),
    checkpoint(out, "home"),
    ...key(79, 0x40000000 | 79),
    wait(),
    checkpoint(out, "right"),
    ...key(80, 0x40000000 | 80),
    wait(),
    checkpoint(out, "left"),
    ...key(81, 0x40000000 | 81),
    wait(),
    checkpoint(out, "down"),
    ...key(82, 0x40000000 | 82),
    wait(),
    checkpoint(out, "up"),
    ...key(77, 0x40000000 | 77),
    wait(),
    checkpoint(out, "end"),
    ...key(74, 0x40000000 | 74),
    wait(),
    input(5, {
      2: state.grid.left + state.grid.width / 2,
      3: state.grid.top + state.grid.height / 2,
      11: -34,
    }),
    wait(),
    checkpoint(out, "wheel"),
    { type: "resize", width: 740, height: 600 },
    wait(),
    checkpoint(out, "resized"),
    { type: "hide" },
    checkpoint(out, "hidden"),
    { type: "show" },
    wait(),
    checkpoint(out, "shown"),
    {
      type: "resize",
      width: state.geometry.geometry.width,
      height: state.geometry.geometry.height,
    },
    wait(),
    checkpoint(out, "restored-size"),
    ...click(state.close),
    wait(40),
    checkpoint(out, "closed"),
    { type: "dispose" },
    checkpoint(out, "disposed"),
  ];
  return {
    steps: steps.flatMap((step) =>
      step.type === "checkpoint" && !/\/(?:empty|hidden|closed|disposed)\.json$/.test(step.snapshot)
        ? [{ type: "wait-for-assets", maxFrames: 120 }, step]
        : [step],
    ),
  };
}
