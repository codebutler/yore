import { expect, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import type { LayoutState, RenderSnapshot } from "./types.ts";
import {
  validateGridAutoFillLayout,
  validateGridAutoFillLayoutInput,
  validateGridAutoFillSnapshot,
} from "./layout-contract.ts";

test("Grid auto-fill widths admit only own-present finite positive values", () => {
  for (const field of ["autoColumnsMin", "autoFillColumnWidth"] as const) {
    for (const value of [0, -1, NaN, Infinity, -Infinity])
      expect(() => {
        validateGridAutoFillLayout({ [field]: value });
      }).toThrow(`${field} must be finite and greater than zero`);
    expect(() => {
      validateGridAutoFillLayout({ [field]: 1 });
    }).not.toThrow();
    expect(() => {
      validateGridAutoFillLayout({ [field]: undefined });
    }).not.toThrow();
  }
  expect(() => {
    validateGridAutoFillLayout({ gap: 0 });
  }).not.toThrow();
});

test("defensive renderer admission includes inherited snapshot and patch values", () => {
  const inherited = Object.create({ autoColumnsMin: 0 }) as Partial<LayoutState>;
  expect(() => {
    validateGridAutoFillLayout(inherited);
  }).not.toThrow();
  expect(() => {
    validateGridAutoFillLayoutInput(inherited);
  }).toThrow("autoColumnsMin must be finite and greater than zero");
  const snapshot: RenderSnapshot = new Box().flow("grid").snapshot();
  Object.setPrototypeOf(snapshot.state.layout, { autoColumnsMin: 0 });
  expect(() => {
    validateGridAutoFillSnapshot(snapshot);
  }).toThrow("autoColumnsMin must be finite and greater than zero");
});
