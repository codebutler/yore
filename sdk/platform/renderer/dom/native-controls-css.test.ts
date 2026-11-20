import { expect, test } from "bun:test";
import { sliderIntrinsicSize } from "../slider-defaults.ts";
import {
  NATIVE_CONTROLS_CSS,
  SLIDER_LABELLED_ATTRIBUTE,
  SLIDER_LABELLED_HEIGHT,
  SLIDER_WRAPPER_ATTRIBUTE,
} from "./native-controls-css.ts";

test("a labelled slider is as tall on the DOM as the shared intrinsic size Skia lays out", () => {
  const shared = sliderIntrinsicSize("horizontal", [{ value: 1, label: "1" }]).height;
  expect(shared).toBe(34);
  expect(SLIDER_LABELLED_HEIGHT).toBe(shared);
  expect(NATIVE_CONTROLS_CSS).toContain(
    `[${SLIDER_WRAPPER_ATTRIBUTE}][${SLIDER_LABELLED_ATTRIBUTE}] { height: ${String(shared)}px; }`,
  );
});

test("an unmarked slider's wrapper takes the bare range's box", () => {
  const plain = sliderIntrinsicSize("horizontal", []);
  expect(NATIVE_CONTROLS_CSS).toMatch(
    new RegExp(
      `\\[${SLIDER_WRAPPER_ATTRIBUTE}\\] \\{[^}]*width: ${String(plain.width)}px;[^}]*height: ${String(plain.height)}px;`,
    ),
  );
});
