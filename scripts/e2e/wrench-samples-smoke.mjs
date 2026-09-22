#!/usr/bin/env bun
// Browser smoke test for Wrench's samples (js/apps/wrench/samples/): each
// committed project is opened in the real IDE, Run with F5, driven through
// real keyboard/mouse input, and its visible result asserted. Uses the
// repository's browser driver (agent-browser), never Playwright.
//
//   bunx agent-browser --session wrench-smoke --args "--no-sandbox" \
//     open "http://127.0.0.1:8000/?user=Eric&saver=0&welcome=0"
//   bun scripts/e2e/wrench-samples-smoke.mjs wrench-smoke
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const [session] = process.argv.slice(2);
assert.ok(session, "Usage: wrench-samples-smoke.mjs <agent-browser session>");

function ab(...args) {
  const run = spawnSync("bunx", ["agent-browser", "--session", session, "--json", ...args], {
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  const envelope = JSON.parse(run.stdout || "{}");
  assert.equal(envelope.success, true, envelope.error ?? run.stderr);
  return envelope.data;
}
const evaluate = (fn, ...args) =>
  ab("eval", `(${fn.toString()})(...${JSON.stringify(args)})`).result;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, fn, ...args) {
  for (let i = 0; i < 60; i++) {
    const value = evaluate(fn, ...args);
    if (value) return value;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// ── Page-side probes (run inside the browser) ─────────────────────────────
async function openSample(file) {
  const vfs = await import("/js/vfs/index.ts");
  const text = await (await fetch(`/js/apps/wrench/samples/${file}`)).text();
  try {
    await vfs.mkdir("/Home/Documents/Wrench");
  } catch {}
  const path = `/Home/Documents/Wrench/smoke-${file}`;
  await vfs.write(path, { type: "wrench", creator: "wrench", body: text });
  const registry = await import("/js/app-registry.ts");
  const app = await registry.loadAppModule("wrench");
  await app.openFile({ path });
  return true;
}
function runWindow() {
  return !!document.querySelector('.yore-window[name^="wrench-run"]');
}
function runText() {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  return win ? win.innerText + "\n" + collectShadowText(win) : "";
  function collectShadowText(node) {
    let text = "";
    for (const child of node.children ?? []) {
      if (child.shadowRoot) text += child.shadowRoot.textContent + "\n";
      text += collectShadowText(child);
    }
    return text;
  }
}
function focusField(index) {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  const inputs = [];
  const walk = (node) => {
    for (const child of node.children ?? []) {
      if (child.tagName === "INPUT") inputs.push(child);
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  };
  walk(win);
  const input = inputs[index];
  input.focus();
  input.select();
  return true;
}
function centerOf(label) {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  let found = null;
  const walk = (node) => {
    for (const child of node.children ?? []) {
      if (!found && child.tagName === "BUTTON" && child.textContent.trim() === label) found = child;
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  };
  walk(win);
  const r = found.getBoundingClientRect();
  return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
}
function dialogText() {
  const dialog = document.querySelector(".yore-dialog");
  if (!dialog) return "";
  let text = dialog.innerText;
  const walk = (node) => {
    for (const child of node.children ?? []) {
      if (child.shadowRoot) text += child.shadowRoot.textContent;
      walk(child);
    }
  };
  walk(dialog);
  return text;
}
async function killWrench() {
  const registry = await import("/js/app-registry.ts");
  registry.killApp("wrench");
  return true;
}

// ── Driver ───────────────────────────────────────────────────────────────
async function start(file) {
  evaluate(killWrench);
  await sleep(500);
  await evaluate(openSample, file);
  await sleep(2500);
  ab("press", "F5");
  await until("the run window", runWindow);
  await sleep(800);
}
async function click(label) {
  const [x, y] = evaluate(centerOf, label);
  ab("mouse", "move", String(x), String(y));
  ab("mouse", "down");
  ab("mouse", "up");
  await sleep(600);
}

const results = [];

await start("hello.wrench");
evaluate(focusField, 0);
ab("keyboard", "type", "Ada");
await click("Say Hello");
await until("the MsgBox sheet", () => !!document.querySelector(".yore-dialog"));
const greeting = evaluate(dialogText);
assert.match(greeting, /Hello, Ada!/, `MsgBox said: ${greeting}`);
assert.match(evaluate(runText), /Hello, Ada!/, "the label shows the greeting");
results.push("hello: label + MsgBox say Hello, Ada!");

await start("tip-calculator.wrench");
assert.match(evaluate(runText), /Total: \$46\.00/, "Form_Load shows the default total");
evaluate(focusField, 0);
ab("keyboard", "type", "100");
await sleep(600);
assert.match(evaluate(runText), /Total: \$115\.00/, "the Change event recomputes");
evaluate(focusField, 1);
ab("keyboard", "type", "20");
await click("Calculate");
assert.match(evaluate(runText), /Total: \$120\.00/, "Calculate recomputes");
results.push("tip-calculator: $46.00 on load, $115.00 on change, $120.00 on Calculate");

evaluate(killWrench);
for (const line of results) console.log(`PASS ${line}`);
