#!/usr/bin/env bun
/** @import * as ZodTypes from "zod" */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { z } from "zod";

const boxSchema = z.looseObject({
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
});
export const domGeometrySchema = z.looseObject({
  frame: z.looseObject({ width: z.number(), height: z.number() }),
  buttons: z.array(z.looseObject({ text: z.string(), rect: boxSchema })),
  display: z.looseObject({ rect: boxSchema }),
});
const layoutRectSchema = boxSchema.extend({ right: z.number(), bottom: z.number() });
const skiaGeometrySchema = z.looseObject({
  nodes: z.array(
    z.looseObject({
      kind: z.string(),
      text: z.string().nullable().optional(),
      rect: layoutRectSchema,
    }),
  ),
});

/** @param {ZodTypes.infer<typeof domGeometrySchema>} dom
 * @param {ZodTypes.infer<typeof skiaGeometrySchema>} skia */
export function compareCalculatorGeometry(dom, skia) {
  /** @type {{name:string,dimension:string,delta:number}[]} */
  const comparisons = [];
  /** @param {string} name
   * @param {ZodTypes.infer<typeof boxSchema> | undefined} actual
   * @param {ZodTypes.infer<typeof boxSchema> | undefined} expected */
  const compare = (name, actual, expected) => {
    assert.ok(actual && expected, `Missing ${name}`);
    for (const dimension of /** @type {const} */ (["left", "top", "width", "height"])) {
      const delta = Math.abs(actual[dimension] - expected[dimension]);
      assert.ok(
        Number.isFinite(delta) && delta <= 1,
        `${name}.${dimension}: ${String(actual[dimension])} vs ${String(expected[dimension])}`,
      );
      comparisons.push({ name, dimension, delta });
    }
  };
  compare("frame", skia.nodes.find((node) => node.kind === "application-window")?.rect, {
    left: 0,
    top: 0,
    ...dom.frame,
  });
  const buttons = skia.nodes.filter((node) => node.kind === "button");
  assert.equal(buttons.length, 19);
  assert.equal(dom.buttons.length, 19);
  for (const button of buttons)
    compare(
      `button ${String(button.text)}`,
      button.rect,
      dom.buttons.find((item) => item.text === button.text)?.rect,
    );
  const display = skia.nodes.find((node) => node.kind === "text");
  compare("display", display?.rect, dom.display.rect);
  const body = skia.nodes.find((node) => node.kind === "window-body").rect;
  for (const button of buttons) {
    const rect = button.rect;
    assert.ok(
      rect.left >= body.left &&
        rect.top >= body.top &&
        rect.right <= body.right &&
        rect.bottom <= body.bottom,
      `${String(button.text)} escapes body`,
    );
  }
  for (let i = 0; i < buttons.length; i++)
    for (let j = i + 1; j < buttons.length; j++) {
      const a = buttons[i].rect,
        b = buttons[j].rect;
      assert.ok(
        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
        "Overlapping keys",
      );
    }
  return {
    comparisons: comparisons.length,
    maxDelta: Math.max(...comparisons.map((item) => item.delta)),
    details: comparisons,
  };
}

if (import.meta.main) {
  const [domPath, skiaPath] = process.argv.slice(2);
  assert.ok(domPath && skiaPath, "Usage: compare-calculator-geometry.mjs dom.json result.json");
  console.log(
    JSON.stringify(
      compareCalculatorGeometry(
        domGeometrySchema.parse(JSON.parse(await readFile(domPath, "utf8"))),
        skiaGeometrySchema.parse(JSON.parse(await readFile(skiaPath, "utf8"))),
      ),
      null,
      2,
    ),
  );
}
