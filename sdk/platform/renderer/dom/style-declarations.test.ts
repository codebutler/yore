import { expect, test } from "bun:test";
import type { LinearGradientState, ThemeColor } from "../types.ts";
import { cssColor as color } from "./css-color.ts";
import { linearGradient } from "./paint-css.ts";
import { layoutDeclarations, paintDeclarations } from "./style-declarations.ts";

const set = (declarations: ReturnType<typeof layoutDeclarations>) =>
  declarations.filter(([, value]) => value !== undefined);

test("a box with no content minimum lowers a min-content floor to zero", () => {
  const changes = {
    minWidth: { unit: "min-content" },
    minHeight: { unit: "min-content" },
    width: { unit: "auto" },
  } as const;
  expect(set(layoutDeclarations(changes))).toEqual([
    ["width", "auto"],
    ["min-width", "min-content"],
    ["min-height", "min-content"],
  ]);
  // A canvas: its intrinsic size is its backing store (box × density), so a
  // min-content floor would grow it by the density on every resize.
  expect(set(layoutDeclarations(changes, { contentMinimum: false }))).toEqual([
    ["width", "auto"],
    ["min-width", "0px"],
    ["min-height", "0px"],
  ]);
  expect(
    set(layoutDeclarations({ minWidth: { unit: "px", value: 40 } }, { contentMinimum: false })),
  ).toEqual([["min-width", "40px"]]);
});

test("every layout mode lowers to its display", () => {
  expect(set(layoutDeclarations({ mode: "row" }))).toEqual([
    ["display", "flex"],
    ["flex-direction", "row"],
  ]);
  expect(set(layoutDeclarations({ mode: "column", inline: true }))).toEqual([
    ["display", "inline-flex"],
    ["flex-direction", "column"],
  ]);
  expect(set(layoutDeclarations({ mode: "grid" }))).toEqual([["display", "grid"]]);
  expect(set(layoutDeclarations({ mode: "flow" }))).toEqual([["display", "flow-root"]]);
  expect(set(layoutDeclarations({ mode: "stack" }))).toEqual([
    ["display", "block"],
    ["position", "relative"],
  ]);
  expect(set(layoutDeclarations({ mode: "block", inline: true }))).toEqual([
    ["display", "inline-block"],
  ]);
  expect(set(layoutDeclarations({ gap: 4 }))).toEqual([["gap", "4px"]]);
});

const accent = (opacity: number): ThemeColor => ({ token: "accent", opacity });
const GRADIENT: LinearGradientState = {
  angleDegrees: 90,
  stops: [{ color: accent(0.2) }, { color: accent(0.4) }],
};

test("an overlay is the top background image", () => {
  const out = new Map(paintDeclarations({ background: accent(0.07), overlay: accent(0.1) }));
  expect(out.get("background-image")).toBe(
    `linear-gradient(${color(accent(0.1))}, ${color(accent(0.1))})`,
  );
});

test("an authored text shadow composes with faux bold", () => {
  const shadow = { color: accent(0.5), offsetX: 2, offsetY: 3, blur: 4 };
  const out = new Map(
    paintDeclarations({ typography: { family: "ui", weight: "bold", textShadow: shadow } }),
  );
  expect(out.get("text-shadow")).toBe(
    `calc(var(--yore-faux-bold, 1) * 1px) 0 0 currentColor, 2px 3px 4px ${color(shadow.color)}`,
  );
  expect(out.get("--yore-authored-text-shadow")).toBe(`2px 3px 4px ${color(shadow.color)}`);
});

test("a bold widget composes an inherited authored text shadow", () => {
  const out = new Map(paintDeclarations({ typography: { family: "ui", weight: "bold" } }));
  expect(out.get("text-shadow")).toBe(
    "calc(var(--yore-faux-bold, 1) * 1px) 0 0 currentColor, var(--yore-authored-text-shadow, 0 0 0 transparent)",
  );
});

test("an overlay stacks over a gradient", () => {
  const out = new Map(paintDeclarations({ overlay: accent(0.1), linearGradient: GRADIENT }));
  expect(out.get("background-image")).toBe(
    `linear-gradient(${color(accent(0.1))}, ${color(accent(0.1))}), ${String(linearGradient(GRADIENT))}`,
  );
});

test("an overlay over grid lines gives the wash a layer of its own in the sizes", () => {
  const out = new Map(
    paintDeclarations({ overlay: accent(0.1), gridLines: { color: accent(0.3), spacing: 8 } }),
  );
  expect(out.get("background-image")?.startsWith("linear-gradient(")).toBe(true);
  expect(out.get("background-size")).toBe("auto, 8px 8px, 8px 8px");
});

test("clearing the overlay clears the image it added", () => {
  const out = new Map(paintDeclarations({ overlay: undefined }));
  expect(out.has("background-image")).toBe(true);
  expect(out.get("background-image")).toBeUndefined();
});

test("an overlay never replaces the layers of a ruled-lines fill", () => {
  const out = new Map(
    paintDeclarations({
      overlay: accent(0.1),
      ruledLines: { color: accent(0.3), offset: 0 },
      typography: { lineHeight: 1.5 },
    }),
  );
  expect(out.has("background-image")).toBe(false);
  expect(out.has("background-size")).toBe(false);
});

test("clearing the overlay over a gradient leaves the gradient alone", () => {
  const out = new Map(paintDeclarations({ overlay: undefined, linearGradient: GRADIENT }));
  expect(out.get("background-image")).toBe(linearGradient(GRADIENT));
  expect(out.has("background-size")).toBe(false);
});
