#!/usr/bin/env bun
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export function compareCalculatorGeometry(dom, skia) {
  const comparisons = [];
  const compare = (name, actual, expected) => {
    assert.ok(actual && expected, `Missing ${name}`);
    for (const dimension of ["left", "top", "width", "height"]) {
      const delta = Math.abs(actual[dimension] - expected[dimension]);
      assert.ok(
        Number.isFinite(delta) && delta <= 1,
        `${name}.${dimension}: ${actual[dimension]} vs ${expected[dimension]}`,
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
      `button ${button.text}`,
      button.rect,
      dom.buttons.find((item) => item.text === button.text)?.rect,
    );
  const display = skia.nodes.find((node) => node.kind === "label");
  compare("display", display?.rect, dom.display.rect);
  const body = skia.nodes.find((node) => node.kind === "window-body").rect;
  for (const button of buttons) {
    const rect = button.rect;
    assert.ok(
      rect.left >= body.left &&
        rect.top >= body.top &&
        rect.right <= body.right &&
        rect.bottom <= body.bottom,
      `${button.text} escapes body`,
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
        JSON.parse(await readFile(domPath, "utf8")),
        JSON.parse(await readFile(skiaPath, "utf8")),
      ),
      null,
      2,
    ),
  );
}
