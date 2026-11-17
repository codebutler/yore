#!/usr/bin/env bun
/** @import * as AgentBrowserJsonTypes from "./lib/agent-browser-json.ts" */
// Wrench's real runtime: a block adopted in Card's Load must open its
// timer-started Dialog on Card, including after Card gets a fresh window.
// Start dev-server.py and open one agent-browser session with
// ?user=<name>&saver=0&welcome=0, then run this with its session name.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { z } from "zod";
import { createJsonEvaluator } from "./lib/agent-browser-json.ts";

const [session] = process.argv.slice(2);
assert.ok(session, "Usage: wren-form-timer-caller.mjs <agent-browser session>");

/** @param {string[]} args */
function ab(...args) {
  const run = spawnSync("bunx", ["agent-browser", "--session", session, "--json", ...args], {
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  const envelope = z
    .object({ success: z.boolean(), error: z.unknown().optional() })
    .parse(JSON.parse(run.stdout || "{}"));
  assert.equal(envelope.success, true, envelope.error ?? run.stderr);
  return run.stdout;
}
// All evaluation arguments here are finite button labels/form IDs or absent.
const evaluate = createJsonEvaluator((args) => ab(...args));
/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @template {AgentBrowserJsonTypes.JsonValue[]} Args
 * @template {AgentBrowserJsonTypes.JsonValue} Result
 * @param {string} label
 * @param {(...args:Args) => Result | Promise<Result>} probe
 * @param {Args} args */
async function until(label, probe, ...args) {
  for (let i = 0; i < 60; i++) {
    const value = evaluate(probe, ...args);
    if (value) return value;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function seed() {
  const vfs = await import("/sdk/system/files.ts");
  const pm = await import("/sdk/wren/runtime/project-model.ts");
  const fm = await import("/sdk/wren/runtime/form-model.ts");
  const source = await (
    await fetch("/test-fixtures/wrench/legacy-samples/address-book.wrench")
  ).text();
  let project = pm.parseProject(source);
  const card = project.forms.find((form) => form.id === "f_card");
  let code = card.doc.code.replace(
    'import "system/dialog" for Dialog',
    'import "system/dialog" for Dialog\nimport "std/timers" for Timers',
  );
  code = code.replace(
    "emailLabel.labelFor(emailText)",
    `emailLabel.labelFor(emailText)
    _timer = Timers.every(250) {
      _timer.cancel()
      Dialog.alert("Timer on Card")
    }`,
  );
  project = pm.replaceForm(project, "f_card", fm.setCode(card.doc, code));
  const starter = pm.formAppProject().project.app.entries[0];
  project = {
    ...project,
    project: {
      ...project.project,
      defaultTarget: starter.id,
      app: {
        ...project.project.app,
        entries: [{ ...starter, startup: project.project.startup }],
      },
    },
  };
  for (const folder of [
    "/Home/Library/Wrench",
    "/Home/Library/Wrench/Libraries",
    "/Home/Documents/Wrench",
  ])
    if (!(await vfs.exists(folder))) await vfs.mkdir(folder);
  await vfs.write("/Home/Library/Wrench/Libraries/Contacts.wrench", {
    type: "wrench",
    creator: "wrench",
    body: await (
      await fetch("/test-fixtures/wrench/legacy-samples/contacts-library.wrench")
    ).text(),
  });
  const path = "/Home/Documents/Wrench/step2-timer-caller.wrench";
  await vfs.write(path, {
    type: "wrench",
    creator: "wrench",
    body: pm.serializeProject(project),
  });
  const app = await (await import("/sdk/system/apps.ts")).loadAppModule("wrench");
  await app.openFile({ path });
  return true;
}

/** @param {string} label
 * @param {string} form */
function buttonPoint(label, form) {
  const win = [...document.querySelectorAll(".yore-window")].find((item) =>
    form === "dialog"
      ? item.classList.contains("yore-dialog")
      : item.getAttribute("name")?.endsWith(`:${form}`),
  );
  if (!win) return null;
  /** @type {{element:Element|null}} */
  const selected = { element: null };
  /** @param {Element | ShadowRoot} node */
  function walk(node) {
    for (const child of node.children) {
      if (child.tagName === "BUTTON" && child.textContent.trim() === label)
        selected.element = child;
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  }
  walk(win);
  const found = selected.element;
  if (!found) return null;
  const box = found.getBoundingClientRect();
  return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
}

/** @param {string} label
 * @param {string} form */
async function click(label, form) {
  const point = await until(`${label} button`, buttonPoint, label, form);
  ab("mouse", "move", String(point[0]), String(point[1]));
  ab("mouse", "down");
  ab("mouse", "up");
}

async function parentProbe() {
  const { desktopWindowSystem } =
    await import("/sdk/system/windows/internal/desktop-window-binding.ts");
  const system = desktopWindowSystem();
  const card = system.windows().find((window) => window.name().endsWith(":f_card"));
  const alert = !!document.querySelector(".yore-dialog");
  if (!card || !alert) return null;
  window.__timerCard = card;
  return {
    card: card.name(),
    parented: system.inputWindow(card) !== card,
    fresh: card !== window.__firstTimerCard,
  };
}

// Open the real IDE, run Book, and open Card through its Add button. Card's
// Form Load starts the timer; its alert is another sheet above Card.
evaluate(seed);
await sleep(1200);
ab("press", "F5");
await until("Book window", () => !!document.querySelector('.yore-window[name$=":f_1"]'));
await click("Add", "f_1");
const first = await until("Card timer alert", parentProbe);
assert.equal(first.parented, true, "timer alert must be a sheet on Card");
evaluate(() => {
  window.__firstTimerCard = window.__timerCard;
  return true;
});

await click("OK", "dialog");
await click("Cancel", "f_card");
await until("Card unload", () => !document.querySelector('.yore-window[name$=":f_card"]'));
await click("Add", "f_1");
const second = await until("Card timer alert after reload", parentProbe);
assert.equal(second.fresh, true, "Card must have a new window after its unload");
assert.equal(second.parented, true, "reloaded Card's timer alert must use its new window");
console.log("PASS Form2 Load timer Dialog is parented to Form2 on both loads");
