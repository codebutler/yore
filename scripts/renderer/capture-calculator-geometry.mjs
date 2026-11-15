#!/usr/bin/env bun
// Read a mounted calculator using the repository's browser driver.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { z } from "zod";
import { domGeometrySchema } from "./compare-calculator-geometry.mjs";

function probe() {
  const root = document.querySelector('.yore-window[app="calc"]');
  if (!root) throw new Error("Mount the calculator before capturing geometry");
  const origin = root.getBoundingClientRect();
  const buttons = [];
  let display;
  /** @param {Element} element */
  const rect = (element) => {
    const value = element.getBoundingClientRect();
    return {
      left: value.left - origin.left,
      top: value.top - origin.top,
      width: value.width,
      height: value.height,
    };
  };
  /** @param {Element | ShadowRoot} parent */
  const walk = (parent) => {
    for (const element of parent.children) {
      if (element.tagName === "BUTTON")
        buttons.push({ text: element.textContent, rect: rect(element) });
      if (
        !element.childElementCount &&
        element.tagName !== "BUTTON" &&
        getComputedStyle(element).fontFamily.includes("Bitcount Single Ink")
      )
        display = { text: element.textContent, rect: rect(element) };
      walk(element);
      if (element.shadowRoot) walk(element.shadowRoot);
    }
  };
  walk(root);
  return { frame: { width: origin.width, height: origin.height }, buttons, display };
}

const [session, out] = process.argv.slice(2);
assert.ok(session && out, "Usage: capture-calculator-geometry.mjs session output.json");
const run = spawnSync(
  "bunx",
  ["agent-browser", "--session", session, "--json", "eval", `(${probe.toString()})()`],
  { encoding: "utf8" },
);
if (run.error) throw run.error;
assert.equal(run.status, 0, run.stderr || run.stdout);
const envelope = z
  .object({
    success: z.boolean(),
    error: z.unknown().optional(),
    data: z.object({ result: domGeometrySchema }),
  })
  .parse(JSON.parse(run.stdout));
assert.equal(envelope.success, true, envelope.error);
assert.equal(envelope.data.result.buttons.length, 19);
assert.ok(envelope.data.result.display);
writeFileSync(out, JSON.stringify(envelope.data.result, null, 2) + "\n");
