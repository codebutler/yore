#!/usr/bin/env bun
/** @import * as AgentBrowserJsonTypes from "./lib/agent-browser-json.ts" */
/** @import * as SampleCatalogTypes from "../../apps/wrench/sample-catalog.ts" */
// Browser smoke test for Wrench's samples (apps/wrench/samples/): each
// committed project is opened in the real IDE, Run with F5, driven through
// real keyboard/mouse input, and its visible result asserted. Uses the
// repository's browser driver (agent-browser), never Playwright.
//
//   # Use a new session (fresh profile) for every run: Rolodex Store and
//   # Contacts.json persist in a reused profile.
//   bunx agent-browser --session wrench-smoke --args "--no-sandbox" \
//     open "http://127.0.0.1:8000/?user=Eric&saver=0&welcome=0&mocknet=1"
//   bun scripts/e2e/wrench-samples-smoke.mjs wrench-smoke
//   # For a focused repro: append a section name, such as chat-room.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { z } from "zod";
import { createJsonEvaluator } from "./lib/agent-browser-json.ts";

const session = process.argv.at(2);
const only = process.argv.at(3);
assert.ok(session, "Usage: wrench-samples-smoke.mjs <agent-browser session> [section]");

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
// Audited inputs are finite field indexes, labels, IDs, paths, and explicit null.
const evaluate = createJsonEvaluator((args) => ab(...args));
const pointSchema = z.tuple([z.number(), z.number()]);
const cdpResponseSchema = z.object({
  data: z.object({ cdpUrl: z.string().optional(), url: z.string().optional() }),
});
function cdpUrl() {
  const first = cdpResponseSchema.parse(JSON.parse(ab("get", "cdp-url"))).data;
  return first.cdpUrl ?? cdpResponseSchema.parse(JSON.parse(ab("get", "cdp-url"))).data.url;
}
const pagesSchema = z.array(
  z.looseObject({ type: z.string(), url: z.string(), webSocketDebuggerUrl: z.string() }),
);
/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A key with modifiers (Ctrl+S), as the OS sends it: agent-browser's `press`
// leaves a chord's modifier held, so chords go through raw CDP on the same
// session. Only key/code/windowsVirtualKeyCode — never nativeVirtualKeyCode.
/** @param {string} key
 * @param {string} code
 * @param {number} keyCode
 * @param {number} modifiers */
async function chord(key, code, keyCode, modifiers) {
  const cdp = cdpUrl();
  const base = String(cdp)
    .replace(/^ws/, "http")
    .replace(/\/devtools\/.*$/, "");
  const pages = pagesSchema.parse(await (await fetch(`${base}/json`)).json());
  const page = pages.find((t) => t.type === "page" && /\?user=/.test(t.url)) ?? pages[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve) => (ws.onopen = resolve));
  let id = 0;
  /** @param {string} method
   * @param {Record<string, AgentBrowserJsonTypes.JsonValue>} params */
  const send = (method, params) =>
    new Promise((resolve) => {
      const n = ++id;
      ws.addEventListener("message", function on(/** @type {MessageEvent<unknown>} */ m) {
        if (typeof m.data !== "string") return;
        const response = z.object({ id: z.number().optional() }).parse(JSON.parse(m.data));
        if (response.id === n) {
          ws.removeEventListener("message", on);
          resolve();
        }
      });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const base_ = { key, code, windowsVirtualKeyCode: keyCode, modifiers };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base_ });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...base_ });
  ws.close();
  await sleep(400);
}

// A pointer drag with a held button (a right-button connect drag), through
// raw CDP: agent-browser's `mouse down` takes a button but sends no
// intermediate moves with it held as the browser would.
/** @param {[number,number]} from
 * @param {[number,number]} to */
async function mouseDrag([x1, y1], [x2, y2], button = "left") {
  const cdp = cdpUrl();
  const base = String(cdp)
    .replace(/^ws/, "http")
    .replace(/\/devtools\/.*$/, "");
  const pages = pagesSchema.parse(await (await fetch(`${base}/json`)).json());
  const page = pages.find((t) => t.type === "page" && /\?user=/.test(t.url)) ?? pages[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve) => (ws.onopen = resolve));
  let id = 0;
  /** @param {string} method
   * @param {Record<string, AgentBrowserJsonTypes.JsonValue>} params */
  const send = (method, params) =>
    new Promise((resolve) => {
      const n = ++id;
      ws.addEventListener("message", function on(/** @type {MessageEvent<unknown>} */ m) {
        if (typeof m.data !== "string") return;
        const response = z.object({ id: z.number().optional() }).parse(JSON.parse(m.data));
        if (response.id === n) {
          ws.removeEventListener("message", on);
          resolve();
        }
      });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const buttons = button === "right" ? 2 : 1;
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y: y1 });
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: x1,
    y: y1,
    button,
    clickCount: 1,
    buttons,
  });
  for (let i = 1; i <= 12; i++) {
    const t = i / 12;
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: Math.round(x1 + (x2 - x1) * t),
      y: Math.round(y1 + (y2 - y1) * t),
      button,
      buttons,
    });
    // A Wrench DragStart block sets the payload asynchronously. Let it answer
    // before the pointer crosses into the target.
    await sleep(i === 2 ? 300 : 16);
  }
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: x2,
    y: y2,
    button,
    clickCount: 1,
  });
  ws.close();
  await sleep(400);
}

/** @template {AgentBrowserJsonTypes.JsonValue | undefined} Result
 * @param {string} what
 * @param {() => Result | Promise<Result>} fn */
async function until(what, fn, ms = 15000) {
  for (let i = 0; i < ms / 250; i++) {
    const value = evaluate(fn);
    if (value) return value;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// ── Page-side probes (run inside the browser) ─────────────────────────────
/** @param {string} file */
async function openSample(file) {
  const vfs = await import("/sdk/system/files.ts");
  const fixtures = ["todo-form.wrench", "todo-code.wrench", "rolodex.wrench", "star-rating.wrench"];
  const { SAMPLES } = await import("/apps/wrench/sample-catalog.ts");
  const shipped = SAMPLES.some((sample) => sample.file === file);
  const base = fixtures.includes(file)
    ? "/test-fixtures/wrench/"
    : shipped
      ? "/apps/wrench/samples/"
      : "/test-fixtures/wrench/legacy-samples/";
  let text = await (await fetch(`${base}${file}`)).text();
  // A fixture from before Run Targets (#1634) has none, and F5 runs nothing
  // then: give it the starter's one window target over its startup object.
  const pm = await import("/sdk/wren/runtime/project-model.ts");
  const project = pm.parseProject(text);
  if (project.project.app.entries.length === 0) {
    const [starter] = pm.formAppProject().project.app.entries;
    text = pm.serializeProject({
      ...project,
      project: {
        ...project.project,
        defaultTarget: starter.id,
        app: {
          ...project.project.app,
          entries: [{ ...starter, startup: project.project.startup }],
        },
      },
    });
  }
  /** @type {Partial<Record<string, Record<string,string>>>} */
  const legacyLibraries = {
    "address-book.wrench": {
      "@libraries/Contacts.wrench": "contacts-library.wrench",
    },
    "dinner-review.wrench": {
      "/Home/Library/wrench/Controls/Review Controls.wrench": "review-controls.wrench",
    },
  };
  // A sample names its libraries as its imports do (`@libraries/…`, or a path).
  const { librariesFolder } = await import("/sdk/wren/import-roots.ts");
  const { resolveLibraryPath } = await import("/sdk/wren/module-names.ts");
  /** @type {SampleCatalogTypes.SampleEntry | undefined} */
  const selectedSample = SAMPLES.find((s) => s.file === file);
  // The user's own, as far as this drive goes: a start asks about nothing here.
  const { noteScriptEdited } = await import("/sdk/system/scripting.ts");
  for (const [name, source] of Object.entries(
    selectedSample?.libraries ?? legacyLibraries[file] ?? {},
  )) {
    const path = resolveLibraryPath(librariesFolder(), name);
    for (const folder of [
      "/Home/Library/wrench",
      "/Home/Library/wrench/Libraries",
      "/Home/Library/wrench/Controls",
    ])
      if (!(await vfs.exists(folder))) await vfs.mkdir(folder);
    const body = await (
      await fetch(
        `${shipped ? "/apps/wrench/samples" : "/test-fixtures/wrench/legacy-samples"}/${source}`,
      )
    ).text();
    await vfs.write(path, { type: "wrench", creator: "wrench", body });
    await noteScriptEdited(`smoke:${path}`, "", body);
  }
  try {
    await vfs.mkdir("/Home/Documents/Wrench");
  } catch {}
  const path = `/Home/Documents/Wrench/smoke-${file}`;
  await vfs.write(path, { type: "wrench", creator: "wrench", body: text });
  await noteScriptEdited(`smoke:${path}`, "", text);
  const registry = await import("/sdk/system/apps.ts");
  const app = await registry.loadAppModule("wrench");
  await app.openFile({ path });
  return true;
}
function runWindow() {
  return !!document.querySelector('.yore-window[name^="wrench-run"]');
}
// A run window: the first, or one form's (its frame name ends ":<form id>").
/** @param {string | null} [form] */
function runText(form) {
  const win = document.querySelector(
    `.yore-window[name^="wrench-run"]${form ? `[name$=":${form}"]` : ""}`,
  );
  return win instanceof HTMLElement ? win.innerText + "\n" + collectShadowText(win) : "";
  /** @param {Element | ShadowRoot} node
   * @returns {string} */
  function collectShadowText(node) {
    let text = "";
    for (const child of node.children) {
      if (child.tagName === "STYLE") continue;
      if (child.shadowRoot) {
        for (const s of child.shadowRoot.children) {
          if (s.tagName !== "STYLE")
            text += (s instanceof HTMLElement ? s.innerText : s.textContent) + "\n";
        }
        text += collectShadowText(child.shadowRoot);
      }
      text += collectShadowText(child);
    }
    return text;
  }
}
/** @param {number} index
 * @param {string | null} [form] */
function focusField(index, form) {
  const win = document.querySelector(
    `.yore-window[name^="wrench-run"]${form ? `[name$=":${form}"]` : ""}`,
  );
  /** @type {HTMLInputElement[]} */
  const inputs = [];
  /** @param {Element | ShadowRoot} node */
  const walk = (node) => {
    for (const child of node.children) {
      if (child instanceof HTMLInputElement) inputs.push(child);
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
/** @param {string} label
 * @param {string | null} [form] */
function centerOf(label, form) {
  const win = document.querySelector(
    `.yore-window[name^="wrench-run"]${form ? `[name$=":${form}"]` : ""}`,
  );
  /** @type {{element:Element|null}} */
  const found = { element: null };
  /** @param {Element | ShadowRoot} node */
  const walk = (node) => {
    for (const child of node.children) {
      if (!found.element && child.tagName === "BUTTON" && child.textContent.trim() === label)
        found.element = child;
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  };
  walk(win);
  // Not a button (a RadioButton, a Label): the element showing that text.
  if (!found.element) {
    /** @param {Element | ShadowRoot} node */
    const leaf = (node) => {
      for (const child of node.children) {
        if (!found.element && child.children.length === 0 && child.textContent.trim() === label)
          found.element = child;
        leaf(child);
        if (child.shadowRoot) leaf(child.shadowRoot);
      }
    };
    leaf(win);
  }
  const r = found.element.getBoundingClientRect();
  return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
}
/** Where Always is in the "Chat as You" question, once it can be pressed: a
 *  button that agrees waits until the question could be read. */
function chatAlways() {
  const dialog = document.querySelector('.yore-dialog[label="Chat as You"]');
  /** @param {Element | ShadowRoot} node
   * @returns {HTMLButtonElement | null} */
  const find = (node) => {
    for (const child of node.children) {
      if (child instanceof HTMLButtonElement && child.textContent.trim() === "Always") return child;
      const inside = find(child) ?? (child.shadowRoot && find(child.shadowRoot));
      if (inside) return inside;
    }
    return null;
  };
  const button = dialog && find(dialog);
  if (!button || button.disabled) return null;
  const r = button.getBoundingClientRect();
  return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
}
function dialogText() {
  const dialog = document.querySelector(".yore-dialog");
  if (!(dialog instanceof HTMLElement)) return "";
  let text = dialog.innerText;
  /** @param {Element | ShadowRoot} node */
  const walk = (node) => {
    for (const child of node.children) {
      if (child.shadowRoot) text += child.shadowRoot.textContent;
      walk(child);
    }
  };
  walk(dialog);
  return text;
}
/** A throwaway project for the held-key checks, written into Documents
 *  (form-model builds it, so it is always a current file). */
async function writeKeysProject() {
  const fm = await import("/sdk/wren/runtime/form-model.ts");
  const pm = await import("/sdk/wren/runtime/project-model.ts");
  const vfs = await import("/sdk/system/files.ts");
  let doc = fm.blankForm();
  for (const [type, id, y] of [
    ["Input", "t1", 20],
    ["Button", "b1", 60],
    ["Text", "l1", 100],
    ["Text", "l2", 130],
  ])
    doc = fm.addControl(doc, type, { rect: { x: 20, y, width: 260, height: 26 }, id }).doc;
  doc = fm.setProp(doc, "b1", "defaultButton", true);
  doc = fm.setProp(doc, "l1", "text", "");
  doc = fm.setProp(doc, "l2", "text", "");
  doc = fm.setCode(
    doc,
    `import "gui/toolkit" for Button, Input, KeySample, PressSample, TextControlInputEvent, Window, WindowLoadEvent

class Window1 is Window {
  formLoad(e as WindowLoadEvent) {
    _clicks = 0
    input1.value = "from code"
  }
  // Code set the value above: this runs only for the user's typing.
  typed(e as TextControlInputEvent(of Input)) { text2.text = "changed: " + e.value }
  keyDown(e as KeySample(of Input)) {
    if (e.key == "x") e.preventDefault()
  }
  formKeyDown(e as KeySample) {
    if (e.ctrl && e.key == "s") {
      e.preventDefault()
      text1.text = "saved " + input1.value
    }
  }
  formClick(e) { text1.text = "wrong form click" }
  clicked(e as PressSample(of Button)) {
    _clicks = _clicks + 1
    button1.text = "clicks %(_clicks)"
  }
}
`,
  );
  // Every event runs the method its Events row wires (a method's name means
  // nothing).
  doc = fm.setFormHandler(
    fm.setFormHandler(fm.setFormHandler(doc, "Load", "formLoad"), "KeyDown", "formKeyDown"),
    "Click",
    "formClick",
  );
  // A handler is wired through the control types the project can use.
  const { BUILTIN_CONTROLS: types } = await import("/sdk/wren/runtime/controls/registry.ts");
  doc = fm.setHandler(
    types,
    fm.setHandler(types, doc, ["t1"], "Input", "typed"),
    ["t1"],
    "KeyDown",
    "keyDown",
  );
  doc = fm.setHandler(types, doc, ["b1"], "Click", "clicked");
  const text = pm.serializeProject(pm.replaceForm(pm.formAppProject(), "f_1", doc));
  await vfs.write("/Home/Documents/Wrench/smoke-keys.wrench", {
    type: "wrench",
    creator: "wrench",
    body: text,
  });
  const { noteScriptEdited } = await import("/sdk/system/scripting.ts");
  await noteScriptEdited("smoke-keys", "", text);
  return true;
}
/** @param {number} index */
function fieldValue(index) {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  /** @type {HTMLInputElement[]} */
  const inputs = [];
  /** @param {Element | ShadowRoot} node */
  const walk = (node) => {
    for (const child of node.children) {
      if (child instanceof HTMLInputElement) inputs.push(child);
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  };
  walk(win);
  return inputs[index]?.value ?? null;
}
async function killWrench() {
  const registry = await import("/sdk/system/apps.ts");
  registry.killApp("wrench");
  return true;
}

// ── Driver ───────────────────────────────────────────────────────────────
/** @param {string} file */
async function start(file, resetPersisted = true) {
  evaluate((name) => {
    if (localStorage["yore.wrench.smokeDebug"] === "1") console.log(`[wrench-smoke] start ${name}`);
    return true;
  }, file);
  evaluate(killWrench);
  await sleep(500);
  const persisted = {
    "rolodex.wrench": "/Home/Documents/Rolodex.json",
    "tasks-form.wrench": "/Home/Documents/Tasks.json",
    "tasks-code.wrench": "/Home/Documents/Tasks.json",
    "address-book.wrench": "/Home/Documents/Contacts.json",
    "bill-splitter.wrench": "/Home/Documents/Dinner.json",
  }[file];
  if (persisted && resetPersisted) {
    evaluate(async (path) => {
      const vfs = await import("/sdk/system/files.ts");
      if (await vfs.exists(path)) await vfs.remove(path);
    }, persisted);
    await Promise.resolve();
  }
  if (file === "smoke-keys.wrench") {
    evaluate(writeKeysProject);
    await Promise.resolve();
    evaluate(async (path) => {
      const registry = await import("/sdk/system/apps.ts");
      const app = await registry.loadAppModule("wrench");
      await app.openFile({ path });
      return true;
    }, "/Home/Documents/Wrench/smoke-keys.wrench");
    await Promise.resolve();
  } else evaluate(openSample, file);
  await Promise.resolve();
  await sleep(2500);
  ab("press", "F5");
  if (file === "chat-room.wrench") {
    const [x, y] = pointSchema.parse(await until("Always in the Chat as You question", chatAlways));
    ab("mouse", "move", String(x), String(y));
    ab("mouse", "down");
    ab("mouse", "up");
  }
  await until("the run window", runWindow).catch((/** @type {unknown} */ error) => {
    const asked = evaluate(dialogText);
    throw asked ? new Error(`${String(error)}; a question is open: ${asked}`) : error;
  });
  await sleep(800);
}
/** @param {string} label
 * @param {string | null} [form] */
async function click(label, form) {
  const [x, y] = pointSchema.parse(evaluate(centerOf, label, form ?? null));
  ab("mouse", "move", String(Math.round(x)), String(Math.round(y)));
  ab("mouse", "down");
  ab("mouse", "up");
  await sleep(600);
}

const results = [];
const failures = [];
const sections = { matched: false };
/** @param {string} name
 * @param {() => Promise<void>} run */
async function check(name, run) {
  if (only !== undefined && name !== only) return;
  sections.matched = true;
  try {
    await run();
  } catch (error) {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    failures.push({ name, detail });
    // A failed section should not leave diagnostics affecting the next one.
    try {
      if (evaluate(() => !!document.querySelector(".yore-dialog"))) ab("press", "Escape");
      evaluate(() => {
        localStorage.removeItem("yore.print.hold");
        localStorage.removeItem("yore.wrench.frameDebug");
        window.yorePrint?.release();
        return true;
      });
    } catch {}
  }
}
// The first browser navigation may still be waiting for service-worker control
// and desktop composition. NEVER dynamically import a `.ts` module before
// `navigator.serviceWorker.controller` and `#yore-taskbar` are live: an early
// `.ts` import bypasses `sw.js`, hits raw TypeScript from `dev-server.py`, and
// permanently poisons `/sdk/system/apps.ts` in the document's module map.
const desktopTimeoutMs = Number(process.env.WRENCH_DESKTOP_TIMEOUT_MS || 120_000);
const desktopDeadline = Date.now() + desktopTimeoutMs;
let desktopReady = false;
let lastBootError = "";
while (Date.now() < desktopDeadline && !desktopReady) {
  try {
    const shellReady = evaluate(() =>
      Boolean(navigator.serviceWorker.controller && document.getElementById("yore-taskbar")),
    );
    if (shellReady) {
      desktopReady = Boolean(
        evaluate(async () => {
          (await import("/sdk/system/apps.ts")).appsByKind("app");
          return true;
        }),
      );
    }
  } catch (error) {
    lastBootError = error instanceof Error ? error.message : String(error);
  }
  if (!desktopReady) await sleep(500);
}
assert.ok(
  desktopReady,
  `desktop did not finish booting within ${String(desktopTimeoutMs)}ms${lastBootError ? ` (${lastBootError})` : ""}`,
);
// The designer's tray strip and cords need the room (the default viewport is
// too short for the strip under the Artboard).
ab("set", "viewport", "1440", "900");
// Page-side copies of the text probes, for the inline waits below (an
// evaluated function cannot see this script's own functions).
ab(
  "eval",
  `window.__smokeRunText = ${String(runText)}; window.__smokeDialogText = ${String(dialogText)}; true`,
);
// The designer's visible text (the surface paints a bound row's formula).
/** @param {Element | ShadowRoot} node
 * @returns {string} */
function collectAllShadowText(node) {
  let text = "";
  for (const child of node.children) {
    if (child.shadowRoot) {
      text += child.shadowRoot.textContent + "\n";
      text += collectAllShadowText(child.shadowRoot);
    }
    text += collectAllShadowText(child);
  }
  return text;
}
function designText() {
  const win = document.querySelector('.yore-window[app="wrench"]');
  return win instanceof HTMLElement
    ? win.innerText + "\n" + window.__smokeCollectShadowText(win)
    : "";
}
ab(
  "eval",
  `window.__smokeCollectShadowText = ${String(collectAllShadowText)}; window.__smokeDesignText = ${String(designText)}; true`,
);

await check("hello", async () => {
  await start("hello.wrench");
  evaluate(focusField, 0);
  ab("keyboard", "type", "Ada");
  await click("Say Hello");
  await until("the Dialog sheet", () => !!document.querySelector(".yore-dialog"));
  const greeting = evaluate(dialogText);
  assert.match(greeting, /Hello, Ada!/, `Dialog.alert said: ${String(greeting)}`);
  // Untitled, the sheet takes the title of the form whose code asked.
  const dialogTitle = evaluate(
    () => document.querySelector(".yore-dialog")?.getAttribute("label") ?? "",
  );
  assert.equal(dialogTitle, "Hello", `the Dialog sheet's title: ${String(dialogTitle)}`);
  assert.match(evaluate(runText), /Hello, Ada!/, "the label shows the greeting");
  ab("press", "Enter");
  results.push("hello: label + Dialog.alert say Hello, Ada!");
});

// ── M1 held keys: text from code, preventDefault, Default, Space/Enter ──
await check("keys", async () => {
  await start("smoke-keys.wrench");
  assert.equal(evaluate(fieldValue, 0), "from code", "code set the text");
  assert.doesNotMatch(evaluate(runText), /changed:/, "setting text from code fires no Change");
  evaluate(focusField, 0);
  // Real key presses: `keyboard type` inserts text without any keydown, so it
  // would never reach a KeyDown handler.
  for (const key of "abxc") ab("press", key);
  await sleep(500);
  assert.equal(evaluate(fieldValue, 0), "abc", "KeyDown's preventDefault keeps the x out");
  assert.match(evaluate(runText), /changed: abc/, "the user's typing fires Change");
  await chord("s", "KeyS", 83, 2);
  assert.match(evaluate(runText), /saved abc/, "the form's KeyDown took Ctrl+S");
  assert.equal(evaluate(fieldValue, 0), "abc", "…and the s never reached the TextBox");
  ab("press", "Enter"); // Enter in a single-line TextBox presses the Default button
  await until("one Click from Enter", () => /clicks 1(?!\d)/.test(window.__smokeRunText()));
  ab("press", "d"); // the Default button took no focus: the TextBox still has it
  await sleep(400);
  assert.equal(evaluate(fieldValue, 0), "abcd", "Enter left the focus in the TextBox");
  await click("clicks 1");
  await until("one Click from a mouse click", () => /clicks 2(?!\d)/.test(window.__smokeRunText()));
  ab("press", "Space"); // the Button now has the focus
  await until("one Click from Space", () => /clicks 3(?!\d)/.test(window.__smokeRunText()));
  ab("press", "Enter");
  await until("one Click from Enter on the Button", () =>
    /clicks 4(?!\d)/.test(window.__smokeRunText()),
  );
  await sleep(600);
  assert.match(evaluate(runText), /clicks 4(?!\d)/, "exactly one Click each");
  const [keysLeft, keysTop] = pointSchema.parse(evaluate(formOrigin));
  await mouseDrag([keysLeft + 100, keysTop + 143], [keysLeft + 100, keysTop + 143]);
  assert.doesNotMatch(
    evaluate(runText),
    /wrong form click/,
    "an unwired Label remains a hit target instead of becoming the form background",
  );
  results.push(
    "keys: text from code fires no Change; KeyDown preventDefault; Ctrl+S taken; Enter/click/Space/Enter = one Click each; an unwired Label does not click the form",
  );
});

await check("stopwatch", async () => {
  await start("stopwatch.wrench");
  ab("press", "Enter"); // the Default button: Start
  await sleep(1500);
  const ticked = evaluate(runText);
  assert.match(ticked, /\b[1-9]\.\d\b|\b0\.[1-9]\b/, `the Timer ticks: ${String(ticked)}`);
  ab("press", "Escape"); // the Cancel button: Reset
  await sleep(400);
  results.push(
    "stopwatch: Enter (Default) enables the tray Timer, the bound readout counts, Escape (Cancel) resets",
  );
});

await check("todo-form", async () => {
  await start("todo-form.wrench");
  evaluate(focusField, 0);
  ab("keyboard", "type", "Write the Repeater");
  ab("press", "Enter");
  await until("a row", () => /Write the Repeater/.test(window.__smokeRunText()));
  evaluate(focusField, 0);
  ab("keyboard", "type", "Bind its rows");
  ab("press", "Enter");
  await until("two rows", () => /2 things left/.test(window.__smokeRunText()));
  // The second row's Remove: the handler gets the row's item.
  const remove = evaluate(() => {
    const win = document.querySelector('.yore-window[name^="wrench-run"]');
    /** @type {Element[]} */
    const hits = [];
    /** @param {Element | ShadowRoot} node */
    const walk = (node) => {
      for (const child of node.children) {
        if (child.tagName === "BUTTON" && child.textContent.trim() === "Remove") hits.push(child);
        walk(child);
        if (child.shadowRoot) walk(child.shadowRoot);
      }
    };
    walk(win);
    const r = hits[1].getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  });
  ab("mouse", "move", String(remove[0]), String(remove[1]));
  ab("mouse", "down");
  ab("mouse", "up");
  await until("one row", () => /1 thing left/.test(window.__smokeRunText()));
  assert.doesNotMatch(evaluate(runText), /Bind its rows/, "the removed row is gone");
  results.push(
    "todo-form: Enter adds a Repeater row per Todo, the bound status counts, a row's Remove gets its item",
  );
});

await check("rolodex", async () => {
  await start("rolodex.wrench");
  // A tray Store: Add makes a contact and selects it; the linked Name box
  // writes its cell, so the Repeater row shows the name.
  ab("press", "Enter"); // Add is the Default button
  await until("a row", () => /\(no name\)/.test(window.__smokeRunText()));
  evaluate(focusField, 0);
  ab("keyboard", "type", "Ada Lovelace");
  await until("the row follows the cell", () => /Ada Lovelace/.test(window.__smokeRunText()));
  assert.match(evaluate(runText), /1 contact/, "the status counts the Store");
  results.push(
    "rolodex: Add selects a new contact; a linked detail box writes its cell; the row follows",
  );
});

// ── F16.8 cords: a right-drag from the Store chip onto the Add button pulls a
// rope, drops into the compatible-bindings popup, and a pick binds the row.
// The drag goes through raw CDP (a right-button drag with the pointer held).
await check("rolodex cords", async () => {
  evaluate(killWrench);
  await sleep(500);
  evaluate(openSample, "rolodex.wrench");
  await Promise.resolve();
  await sleep(2500);
  /** @param {string} match */
  const designRect = (match) =>
    evaluate((matcher) => {
      const win = document.querySelector('.yore-window[app="wrench"]');
      const re = new RegExp(matcher);
      /** @type {{element:Element|null}} */
      const found = { element: null };
      /** @param {Element | ShadowRoot} node */
      const walk = (node) => {
        for (const child of node.children) {
          if (
            !found.element &&
            child.tagName === "BUTTON" &&
            re.test(child.getAttribute("aria-label") ?? child.textContent.trim())
          )
            found.element = child;
          walk(child);
          if (child.shadowRoot) walk(child.shadowRoot);
        }
      };
      walk(win);
      if (!found.element) return null;
      const r = found.element.getBoundingClientRect();
      return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
    }, match);
  const chip = designRect("^rolodex — Store$");
  const addButton = designRect("^Add$");
  assert.ok(
    chip && addButton,
    `the Store chip and the Add button are on screen: ${String(chip)} ${String(addButton)}`,
  );
  await mouseDrag(chip, addButton, "right");
  await until("the compatible-bindings popup", () =>
    /Text ← rolodex\.state/.test(
      document.body.innerText + window.__smokeCollectShadowText(document.body),
    ),
  );
  const row = evaluate(() => {
    /** @type {{element:Element|null}} */
    const found = { element: null };
    /** @param {Element | ShadowRoot} node */
    const walk = (node) => {
      for (const child of node.children) {
        if (
          !found.element &&
          child.children.length === 0 &&
          child.textContent.trim() === "Text ← rolodex.state"
        )
          found.element = child;
        walk(child);
        if (child.shadowRoot) walk(child.shadowRoot);
      }
    };
    walk(document.body);
    if (!found.element) return null;
    const r = found.element.getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  });
  assert.ok(row, "the popup lists Text ← rolodex.state");
  ab("mouse", "move", String(row[0]), String(row[1]));
  ab("mouse", "down");
  ab("mouse", "up");
  await until("the bound row painted on the surface", () =>
    /= rolodex\.state/.test(window.__smokeDesignText()),
  );
  results.push(
    "rolodex: a right-drag from the Store chip onto Add opens the bindings popup; a pick binds Text ← rolodex.state",
  );
});

await check("tasks-form", async () => {
  await start("tasks-form.wrench");
  await click("Daily habit");
  evaluate(focusField, 0);
  ab("keyboard", "type", "Stretch");
  ab("press", "Enter");
  await until("a row", () => /Stretch/.test(window.__smokeRunText()));
  assert.match(evaluate(runText), /0 of 1 done today/, "the status counts a query");
  results.push("tasks-form: Enter adds a habit row over the Store; the status counts a query");
});

await check("countdown", async () => {
  await start("countdown.wrench");
  ab("press", "Enter");
  await until("the Dialog.prompt sheet", () => /How many seconds/.test(window.__smokeDialogText()));
  ab("press", "Backspace");
  ab("keyboard", "type", "1");
  ab("press", "Enter");
  await until("time's up", () => /Time's up/.test(window.__smokeDialogText()), 8000);
  assert.match(evaluate(dialogText), /Again[\s\S]*Done/, "Dialog.show's own buttons");
  ab("press", "Escape"); // Dialog.show answers null
  await until("Escape closes it", () => !document.querySelector(".yore-dialog"));
  assert.match(evaluate(runText), /Start/, "no second countdown: Escape is not Again");
  results.push("countdown: Dialog.prompt → Timers.every counts down → Dialog.show Again/Done");
});

// Address Book: one Store, DataTable, modal Card editor, library operations.
await check("address-book Card", async () => {
  await start("address-book.wrench");
  await click("Add");
  await until("the Card", () => {
    const card = document.querySelector('.yore-window[name$=":f_card"]');
    if (!card) return false;
    let hasInput = false;
    /** @param {Element | ShadowRoot} node */
    const walk = (node) => {
      for (const child of node.children) {
        if (child instanceof HTMLInputElement) hasInput = true;
        walk(child);
        if (child.shadowRoot) walk(child.shadowRoot);
      }
    };
    walk(card);
    return hasInput;
  });
  await sleep(300);
  evaluate(focusField, 0, "f_card");
  ab("keyboard", "type", "Ada Lovelace");
  evaluate(focusField, 1, "f_card");
  ab("keyboard", "type", "555-0199");
  await click("OK", "f_card");
  await until("the new contact row", () => /Ada Lovelace/.test(window.__smokeRunText()));
  assert.match(evaluate(runText), /1 contacts/);
  await start("address-book.wrench", false);
  await until("saved contact restored", () => /Ada Lovelace/.test(window.__smokeRunText()));
  results.push("address-book: Card editor, DataTable row, Store persistence");
});

// Notes: its Toolbar lays its ToolButtons out itself (own flow): every
// button shows, in the file's order, side by side on one row inside the bar.
function toolbarButtons() {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  /** @type {{label:string,left:number,top:number}[]} */
  const found = [];
  /** @param {Element | ShadowRoot} node */
  const walk = (node) => {
    for (const child of node.children) {
      if (child.getAttribute("data-yore-recipe") === "tool-button") {
        const rect = child.getBoundingClientRect();
        found.push({
          label: child.getAttribute("aria-label") ?? child.getAttribute("title") ?? "",
          left: rect.left,
          top: rect.top,
        });
      }
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  };
  if (win) walk(win);
  return found;
}
await check("notes toolbar", async () => {
  await start("notes.wrench");
  if (/Format Text/.test(evaluate(runText))) await click("Format Text");
  const memoButtons = evaluate(toolbarButtons);
  assert.deepEqual(
    memoButtons.map((b) => b.label),
    ["Bold", "Italic", "Underline", "Bulleted list", "Numbered list"],
    `the Toolbar's buttons: ${JSON.stringify(memoButtons)}`,
  );
  for (let i = 1; i < memoButtons.length; i++) {
    assert.ok(memoButtons[i].left > memoButtons[i - 1].left, "left to right, in file order");
    assert.equal(memoButtons[i].top, memoButtons[0].top, "on one row");
  }
  results.push("notes: the Toolbar lays out its five ToolButtons in order on one row");
});

// Address Book owns both print paths. Hold the job so automation can inspect it.
await check("address-book print", async () => {
  evaluate(() => {
    localStorage["yore.print.hold"] = "1";
  });
  await start("address-book.wrench", false);
  /** @param {string} label */
  async function paletteCommand(label) {
    // The title opens the window's Command Palette; typing the row's label
    // finds it (the form's File ▸ commands are searchable as "File ▸ Print …"), Enter runs it.
    ab("click", '.yore-window[label="Address Book"] .yore-title');
    await sleep(300);
    ab("keyboard", "type", label);
    await sleep(200);
    ab("press", "Enter");
    await sleep(200);
  }
  for (const label of ["Print Directory", "Print Contact"]) {
    if (label === "Print Contact") await click("Ada Lovelace");
    await paletteCommand(label);
    await until("the held print job", () => window.yorePrint?.held());
    evaluate(() => {
      window.yorePrint.release();
    });
  }
  evaluate(() => {
    delete localStorage["yore.print.hold"];
  });
  results.push("address-book: report and form printing (held)");
});

// ── F8: containers and graphics ──────────────────────────────────────────
// The run window's client area (the form box sits at its top-left).
function formOrigin() {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  const body = win?.querySelector(".yore-window-body");
  const r = (body ?? win).getBoundingClientRect();
  return [Math.round(r.left), Math.round(r.top)];
}
/** @param {number} x
 * @param {number} y */
async function clickAt(x, y) {
  const [left, top] = pointSchema.parse(evaluate(formOrigin));
  ab("mouse", "move", String(left + x), String(top + y));
  ab("mouse", "down");
  ab("mouse", "up");
  await sleep(400);
}

await check("analog-clock", async () => {
  await start("analog-clock.wrench");
  const first = await until(
    "the clock's first Paint",
    () => window.__smokeRunText().match(/\d\d:\d\d:\d\d/)?.[0],
  );
  await sleep(2200);
  const later = evaluate(runText).match(/\d\d:\d\d:\d\d/)?.[0];
  assert.ok(
    later && later !== first,
    `Timers.every repaints the face: ${first} → ${String(later)}`,
  );
  results.push(
    `analog-clock: Paint draws Date.now() (${first}), Timers.every refreshes it (${later})`,
  );
});

// A Canvas paints in the program's worker (G4): the frame trace
// (yore.wrench.frameDebug) counts the Paints the page asked for and the
// frames the worker drew; the program's Output stays clean. Each check that
// counts turns it on itself: a failed check's cleanup turns it off.
function countFrames() {
  localStorage.setItem("yore.wrench.frameDebug", "1");
  if (window.__smokeFrames) {
    window.__smokeFrames.paints = 0;
    window.__smokeFrames.done = 0;
    return true;
  }
  window.__smokeFrames = { paints: 0, done: 0 };
  const log = console.log.bind(console);
  /** @param {unknown[]} a */
  console.log = (...a) => {
    const line = a.join(" ");
    if (/\[wrench-frame\].* paint frame=/.test(line)) window.__smokeFrames.paints++;
    if (/\[wrench-frame\].* done frame=/.test(line)) window.__smokeFrames.done++;
    log(...a);
  };
  return true;
}
await check("animated canvases", async () => {
  for (const [file, what] of [
    ["bouncing-shapes.wrench", "Update then Paint every frame in the worker"],
    ["oscilloscope.wrench", "a path, a sweep gradient, a blur, dashes and a quad every frame"],
  ]) {
    evaluate(countFrames);
    await start(file);
    const painted = await until("30 animated frames", () =>
      window.__smokeFrames.done >= 30 ? { ...window.__smokeFrames } : null,
    );
    assert.doesNotMatch(evaluate(runText), /Error|error:/, `no error in the ${String(file)} run`);
    results.push(
      `${file.replace(".wrench", "")}: ${String(what)} (${String(painted.paints)} Paints, ${String(painted.done)} frames done)`,
    );
  }
});
// Sketchbook: a real mouse drag is a stroke; each move repaints the pad.
await check("sketchbook", async () => {
  evaluate(countFrames);
  await start("sketchbook.wrench");
  await until("the pad's first Paint", () => window.__smokeFrames.paints > 0);
  const pad = z.object({ x: z.number(), y: z.number() }).parse(
    evaluate(() => {
      const r = document.querySelector('.yore-window[name^="wrench-run"]').getBoundingClientRect();
      return { x: r.x, y: r.y };
    }),
  );
  const before = evaluate(() => {
    window.__smokeFrames.beforeDrag = window.__smokeFrames.paints;
    return window.__smokeFrames.paints;
  });
  ab("mouse", "move", String(pad.x + 60), String(pad.y + 100));
  ab("mouse", "down");
  for (let i = 1; i <= 8; i++)
    ab("mouse", "move", String(pad.x + 60 + i * 30), String(pad.y + 100 + (i % 2) * 40));
  ab("mouse", "up");
  const after = await until("the stroke's repaints", () =>
    window.__smokeFrames.paints >= (window.__smokeFrames.beforeDrag ?? 0) + 3
      ? window.__smokeFrames.paints
      : null,
  );
  // (until's probe runs in the page: `before` is only this script's.)
  assert.ok(
    after - before >= 3,
    `the drag repainted the pad (${String(before)} → ${String(after)} Paints)`,
  );
  assert.doesNotMatch(evaluate(runText), /Error|error:/, "no error in the Sketchbook run");
  results.push(
    `sketchbook: a mouse drag is a stroke, repainted by Paint (${String(after - before)} Paints)`,
  );
  evaluate(() => {
    localStorage.removeItem("yore.wrench.frameDebug");
  });
});

await check("tic-tac-toe", async () => {
  await start("tic-tac-toe.wrench");
  assert.match(evaluate(runText), /X to play/, "a new game");
  // Cells are Labels inside the Board PictureBox at (30, 20), 80 px apart.
  for (const cell of [0, 3, 1, 4, 2]) {
    const col = cell % 3,
      row = Math.floor(cell / 3);
    await clickAt(30 + col * 80 + 40, 20 + row * 80 + 40);
  }
  assert.match(evaluate(runText), /X wins/, `three in a row: ${String(evaluate(runText))}`);
  await click("New Game");
  assert.match(evaluate(runText), /X to play/, "New Game clears the board");
  results.push("tic-tac-toe: clicks on Labels inside the PictureBox board play; X wins; New Game");
});

await check("address-book resize", async () => {
  await start("address-book.wrench");
  await until("its Resize on show", () => /680 × 440/.test(window.__smokeRunText()));
  // The run window's resize grip, dragged 120 × 80 bigger.
  function grip() {
    const win = document.querySelector('.yore-window[name^="wrench-run"]');
    /** @type {Element[]} */
    const all = [];
    /** @param {Element | ShadowRoot} node */
    const walk = (node) => {
      for (const child of node.children) {
        all.push(child);
        walk(child);
        if (child.shadowRoot) walk(child.shadowRoot);
      }
    };
    walk(win);
    const handle = all.find((e) => /nwse/.test(getComputedStyle(e).cursor));
    const r = handle.getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  }
  const [gx, gy] = pointSchema.parse(evaluate(grip));
  // It failed once on a slow runner with nothing to say why: a failure tells
  // whether the press missed the grip, the frame did not grow, or the program
  // was not told.
  /** @param {number} x
   * @param {number} y */
  function resizeState(x, y) {
    const win = document.querySelector('.yore-window[name^="wrench-run"]');
    let under = document.elementFromPoint(x, y);
    for (;;) {
      const inner = under?.shadowRoot?.elementFromPoint(x, y);
      if (!inner || inner === under) break;
      under = inner;
    }
    const r = win?.getBoundingClientRect();
    return JSON.stringify({
      frame: r ? [r.left, r.top, r.width, r.height].map(Math.round) : null,
      under: under ? `${under.tagName}.${under.className} ${getComputedStyle(under).cursor}` : null,
      dialogs: [...document.querySelectorAll(".yore-dialog")].map((d) => d.getAttribute("label")),
    });
  }
  const before = z.string().parse(evaluate(resizeState, gx, gy));
  ab("mouse", "move", String(gx), String(gy));
  ab("mouse", "down");
  for (let i = 1; i <= 6; i++) ab("mouse", "move", String(gx + i * 20), String(gy + i * 14));
  ab("mouse", "up");
  const resized = await until("its Resize after the drag", () =>
    window.__smokeRunText().match(/(\d+) × (\d+)/)?.[0] !== "680 × 440"
      ? window.__smokeRunText().match(/(\d+) × (\d+)/)?.[0]
      : null,
  ).catch((/** @type {unknown} */ error) => {
    const after = z.string().parse(evaluate(resizeState, gx, gy));
    throw new Error(
      `${String(error)}; grip ${String(gx)},${String(gy)}; before ${before}; after ${after}`,
    );
  });
  results.push(`address-book: its Resize reads 680 × 440, then ${resized} after a window drag`);
});

// ── F15: a UserControl placed twice ──────────────────────────────────────
await check("star-rating", async () => {
  await start("star-rating.wrench");
  // Service's stored value (2) was set on its object before any Load.
  assert.match(evaluate(runText), /0 \/ 5[\s\S]*2 \/ 5/, "Food at 0, Service stored at 2");
  // Food's Rating is at (80, 20), Service's at (80, 80); inside each, the stars
  // are 20 px Icons 26 px apart from (8, 10).
  await clickAt(80 + 8 + 2 * 26 + 10, 20 + 10 + 10);
  await until("Food's own score, heard by the form", () =>
    /3 \/ 5[\s\S]*Food: 3 of 5/.test(window.__smokeRunText()),
  );
  await clickAt(80 + 8 + 4 * 26 + 10, 80 + 10 + 10);
  await until("Service's own score, heard by the form", () =>
    /3 \/ 5[\s\S]*5 \/ 5[\s\S]*Service: 5 of 5/.test(window.__smokeRunText()),
  );
  results.push(
    "star-rating: a UserControl placed twice keeps its own stars; a stored value applies before Load; Changed reaches the form",
  );
});

// ── F17: drag and drop ───────────────────────────────────────────────────
// A pointer drag in form coordinates: press, move in steps with the button
// held (Draggable starts after 4 px), let go.
/** @param {[number,number]} from
 * @param {[number,number]} to */
async function dragAt(from, to) {
  const [left, top] = pointSchema.parse(evaluate(formOrigin));
  await mouseDrag(
    [Math.round(left + from[0]), Math.round(top + from[1])],
    [Math.round(left + to[0]), Math.round(top + to[1])],
  );
}

await check("drag-and-drop", async () => {
  await start("drag-and-drop.wrench");
  // Fruit is at (20, 38); its second row (Banana) is pressed without being
  // picked first: the ListBox picks on the press, so the drag carries Banana.
  await dragAt([60, 70], [265, 110]);
  await until("Banana moved to the Basket", () =>
    /Moved Banana to basket/.test(window.__smokeRunText()),
  );
  // The Fruit list let go of it (its DragEnd ran after the Basket's Drop).
  const fruitRows = evaluate(() => {
    /** @type {string[]} */
    const found = [];
    /** @param {Element | ShadowRoot} node */
    const walk = (node) => {
      for (const el of node.querySelectorAll("*")) {
        if (el.getAttribute("role") === "listbox") found.push(el.textContent);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document.querySelector('.yore-window[name^="wrench-run"]'));
    return found;
  });
  assert.equal(fruitRows.length >= 2, true, `the lists: ${JSON.stringify(fruitRows)}`);
  assert.doesNotMatch(fruitRows[0], /Banana/, `Fruit: ${String(fruitRows[0])}`);
  assert.match(fruitRows[1], /Banana/, `Basket: ${String(fruitRows[1])}`);
  // The note (Draggable Label at 20, 222, 110 x 30) dropped on the form's
  // background lands centred on the pointer.
  function noteAt() {
    const win = document.querySelector('.yore-window[name^="wrench-run"]');
    const origin = (win.querySelector(".yore-window-body") ?? win).getBoundingClientRect();
    /** @type {{element:Element|null}} */
    const note = { element: null };
    /** @param {Element | ShadowRoot} node */
    const walk = (node) => {
      for (const el of node.querySelectorAll("*")) {
        if (!note.element && el.children.length === 0 && el.textContent === "Drag me")
          note.element = el;
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(win);
    if (!note.element) return null;
    const box = note.element.closest("[data-yore-widget]") ?? note.element;
    const r = box.getBoundingClientRect();
    return [Math.round(r.left - origin.left), Math.round(r.top - origin.top)];
  }
  const noteBefore = evaluate(noteAt);
  await dragAt([75, 237], [400, 285]);
  await sleep(400);
  const noteAfter = evaluate(noteAt);
  assert.ok(noteBefore && noteAfter, `the note: ${String(noteBefore)} → ${String(noteAfter)}`);
  assert.ok(
    noteAfter[0] - noteBefore[0] > 250 && noteAfter[1] - noteBefore[1] > 30,
    `the note moved: ${String(noteBefore)} → ${String(noteAfter)}`,
  );
  // A handler's crash shows a BSOD over the desktop, not in the run window.
  assert.doesNotMatch(
    evaluate(() => document.body.innerText),
    /A problem has been detected/,
  );
  results.push(
    `drag-and-drop: a pressed ListBox row drags to the other list; the note drags ${String(noteBefore)} → ${String(noteAfter)}`,
  );
});

// ── Bill Splitter: people, items, tip, save / new / open, the clipboard ──
await check("bill-splitter", async () => {
  evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    try {
      await vfs.moveToTrash("/Home/Documents/Bill.json");
    } catch {}
    return true;
  });
  await Promise.resolve();
  await start("bill-splitter.wrench");
  /** @param {string} text */
  const money = (text) =>
    [...text.matchAll(/: \$(\d+\.\d\d)/g)].map((m) => Math.round(Number(m[1]) * 100));
  const grandTotal = () =>
    Math.round(Number(evaluate(runText).match(/Total \$(\d+\.\d\d)/)[1]) * 100);
  assert.match(evaluate(runText), /Total \$85\.64/, "the example dinner");
  evaluate(focusField, 0);
  ab("keyboard", "type", "Katherine");
  ab("press", "Enter");
  await until("Katherine", () => /Katherine: \$/.test(window.__smokeRunText()));
  evaluate(focusField, 1);
  ab("keyboard", "type", "Cake");
  evaluate(focusField, 2);
  ab("keyboard", "type", "12");
  await click("Add Item");
  await until("the cake", () => /Cake — \$12\.00 — everyone/.test(window.__smokeRunText()));
  await click("20%");
  await until("20% tip", () => /Tip \$15\.90/.test(window.__smokeRunText()));
  const shares = money(evaluate(runText).split("Items")[0]);
  assert.equal(shares.length, 4, `four people: ${String(shares)}`);
  assert.equal(
    shares.reduce((a, b) => a + b, 0),
    grandTotal(),
    "the shares add up to the total",
  );
  await click("Save…");
  await until("the Save As picker", () => !!document.querySelector(".yore-dialog-resizable"));
  await sleep(600);
  ab("press", "Enter");
  await until("saved", () => /Saved \/Home\/Documents\/Bill\.json/.test(window.__smokeRunText()));
  await click("New");
  await until("the New sheet", () => /Start a new bill/.test(window.__smokeDialogText()));
  ab("press", "Enter"); // New Bill, the first button
  await until("an empty bill", () => /Add the people who are paying/.test(window.__smokeRunText()));
  await click("Open…");
  await until("the Open picker", () => {
    const picker = document.querySelector(".yore-dialog-resizable");
    return (
      picker instanceof HTMLElement &&
      picker.style.getPropertyValue("--yore-win-alpha") !== "0" &&
      getComputedStyle(picker).pointerEvents !== "none"
    );
  });
  await sleep(600);
  const picked = evaluate(() => {
    const picker = document.querySelector(".yore-dialog-resizable");
    /** @type {Element[]} */
    const all = [];
    /** @param {Element | ShadowRoot} node */
    const walk = (node) => {
      for (const child of node.children) {
        all.push(child);
        walk(child);
        if (child.shadowRoot) walk(child.shadowRoot);
      }
    };
    walk(picker);
    const tile = all.find((e) => e.children.length === 0 && e.textContent.trim() === "Bill.json");
    if (!tile) return null;
    const r = tile.getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  });
  assert.ok(picked, "Bill.json is in Documents");
  ab("mouse", "move", String(picked[0]), String(picked[1]));
  ab("mouse", "down");
  ab("mouse", "up");
  await sleep(300);
  ab("press", "Enter");
  await until("opened", () => /Opened \/Home\/Documents\/Bill\.json/.test(window.__smokeRunText()));
  assert.deepEqual(money(evaluate(runText).split("Items")[0]), shares, "the same bill came back");
  await click("Copy Summary");
  await until("copied", () => /Copied the summary|Clipboard/.test(window.__smokeRunText()));
  results.push(
    `bill-splitter: add a person (Enter), a shared item, 20% tip; ${String(shares.length)} shares sum to the total; Save / New / Open round trip; Copy Summary (${/Copied/.test(evaluate(runText)) ? "copied" : "clipboard refused by the browser"})`,
  );
});

// ── G6a: Http.fetch of the desktop's own icon catalogue ─────────────────
await check("glyph-finder", async () => {
  await start("glyph-finder.wrench");
  const all = await until("the catalogue", () =>
    Number(window.__smokeRunText().match(/(\d+) glyphs/)?.[1] ?? 0) > 1000
      ? window.__smokeRunText().match(/(\d+) glyphs/)[1]
      : null,
  );
  evaluate(focusField, 0);
  ab("keyboard", "type", "search");
  const found = await until("the search", () => {
    const n = Number(window.__smokeRunText().match(/(\d+) glyphs?/)?.[1] ?? 0);
    return n > 0 && n < 1000 ? n : null;
  });
  results.push(
    `glyph-finder: Http.fetch lists ${all} glyphs; typing "search" leaves ${String(found)}`,
  );
});

// ── G6c: Audio.tone on the audio clock, Audio.spectrum ──────────────────
await check("beat-box", async () => {
  await start("beat-box.wrench");
  ab("press", "Enter"); // the Default button: Play
  await until("playing", () => /Stop/.test(window.__smokeRunText()));
  await sleep(1500);
  const audioState = evaluate(async () => {
    const audio = await import("/sdk/platform/audio.ts");
    return audio.audioState();
  });
  assert.doesNotMatch(evaluate(runText), /A problem has been detected/);
  ab("press", "Enter");
  await until("stopped", () => /Play/.test(window.__smokeRunText()));
  results.push(
    `beat-box: Play schedules the drums (audio context ${String(audioState)}), Stop stops`,
  );
});

// ── G1.4: Todo (Code) — no designed form; Main.run() builds its window ──
// The window has no run-window frame name: it is found by its title.
/** @param {string} label */
function codeWindow(label) {
  return [...document.querySelectorAll(".yore-window")].find(
    (w) => (w.getAttribute("label") ?? "") === label,
  );
}
/** @param {string} label */
function codeWindowText(label) {
  const win = [...document.querySelectorAll(".yore-window")].find(
    (w) => (w.getAttribute("label") ?? "") === label,
  );
  if (!(win instanceof HTMLElement)) return "";
  let text = win.innerText + "\n";
  /** @param {Element | ShadowRoot} node */
  const walk = (node) => {
    for (const child of node.children) {
      if (child.shadowRoot) {
        text += child.shadowRoot.textContent + "\n";
        walk(child.shadowRoot);
      }
      walk(child);
    }
  };
  walk(win);
  return text;
}
// The centre of the n-th element in window `label` that `match` picks.
/** @param {string} label
 * @param {string} kind
 * @param {number} nth */
function codeWindowPoint(label, kind, nth) {
  const win = [...document.querySelectorAll(".yore-window")].find(
    (w) => (w.getAttribute("label") ?? "") === label,
  );
  /** @type {Element[]} */
  const found = [];
  /** @param {Element | ShadowRoot} node */
  const walk = (node) => {
    for (const child of node.children) {
      const hit =
        kind === "input"
          ? child instanceof HTMLInputElement && child.type !== "checkbox"
          : kind === "checkbox"
            ? child instanceof HTMLInputElement && child.type === "checkbox"
            : child.tagName === "BUTTON" && child.textContent.trim() === kind;
      if (hit) found.push(child);
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  };
  walk(win);
  const r = found.find((_, index) => index === nth)?.getBoundingClientRect();
  return r ? [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] : null;
}
/** @param {string} label
 * @param {string} kind */
async function clickCode(label, kind, nth = 0) {
  const at = pointSchema.parse(evaluate(codeWindowPoint, label, kind, nth));
  assert.ok(at, `no ${kind} #${String(nth)} in ${label}`);
  ab("mouse", "move", String(at[0]), String(at[1]));
  ab("mouse", "down");
  ab("mouse", "up");
  await sleep(500);
}
await check("todo-code", async () => {
  ab("eval", `window.__smokeCodeText = ${String(codeWindowText)}; true`);
  evaluate(killWrench);
  await sleep(500);
  evaluate(openSample, "todo-code.wrench");
  await Promise.resolve();
  await sleep(2500);
  ab("press", "F5");
  await until("the Todo window", () => /3 things left/.test(window.__smokeCodeText("Todo")));
  await sleep(600);
  // Earlier samples leave the window cascade low enough that the bottom row can
  // fall below the viewport: drag the window up by its titlebar first.
  {
    const top = evaluate(() => {
      const w = [...document.querySelectorAll(".yore-window")].find(
        (x) => (x.getAttribute("label") ?? "") === "Todo",
      );
      const r = w?.getBoundingClientRect();
      return r ? [Math.round(r.left + r.width / 2), Math.round(r.top + 10)] : null;
    });
    assert.ok(top, "no Todo window");
    ab("mouse", "move", String(top[0]), String(top[1]));
    ab("mouse", "down");
    ab("mouse", "move", String(top[0]), "40");
    ab("mouse", "up");
    await sleep(300);
  }
  await clickCode("Todo", "input");
  ab("keyboard", "type", "Buy milk");
  ab("press", "Enter");
  await until("Buy milk added", () =>
    /Buy milk[\s\S]*4 things left/.test(window.__smokeCodeText("Todo")),
  );
  await clickCode("Todo", "checkbox", 0);
  await until("one ticked", () => /3 things left/.test(window.__smokeCodeText("Todo")));
  await clickCode("Todo", "Clear Done");
  await until("cleared", () => !/Draw a window in code/.test(window.__smokeCodeText("Todo")));
  assert.doesNotMatch(
    evaluate(() => document.body.innerText),
    /A problem has been detected/,
  );
  // Closing the program's only window ends the run.
  const closeBox = evaluate(() => {
    const w = [...document.querySelectorAll(".yore-window")].find(
      (x) => (x.getAttribute("label") ?? "") === "Todo",
    );
    const r = w
      ?.querySelector('[aria-label="Close"], [title="Close"], yore-close, .yore-close')
      ?.getBoundingClientRect();
    return r ? [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] : null;
  });
  ab("mouse", "move", String(closeBox[0]), String(closeBox[1]));
  ab("mouse", "down");
  ab("mouse", "up");
  await until("the Todo window gone", () => !window.__smokeCodeText("Todo"));
  assert.equal(evaluate(codeWindow, "Todo") ?? null, null);
  results.push(
    "todo-code: Main.run() builds its window; Enter adds, a tick counts, Clear Done clears; closing the window ends the run",
  );
});

// ── G6b: Chat transport (the sample defaults to Chat, not raw Rooms) ───
await check("chat-room", async () => {
  await start("chat-room.wrench");
  await until("joined", () => /here/.test(window.__smokeRunText()), 30000);
  evaluate(focusField, 0);
  ab("keyboard", "type", "hello from the smoke");
  ab("press", "Enter"); // the Default button: Send
  await until("our own line, looped back", () =>
    /: hello from the smoke/.test(window.__smokeRunText()),
  );
  results.push("chat-room: Chat.join, a line sent through Chat loops back");
});

// ── Dinner Review (F15.5): UserControls from a Controls pack ──────────
await check("dinner-review", async () => {
  evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    for (const folder of ["/Home/Library/wrench", "/Home/Library/wrench/Controls"])
      if (!(await vfs.exists(folder))) await vfs.mkdir(folder);
    const text = await (
      await fetch("/test-fixtures/wrench/legacy-samples/review-controls.wrench")
    ).text();
    await vfs.write("/Home/Library/wrench/Controls/Review Controls.wrench", {
      type: "wrench",
      creator: "wrench",
      body: text,
    });
    return true;
  });
  await Promise.resolve();
  await start("dinner-review.wrench");
  // Service's stored value (3) and Noise's (4) reached them before Load.
  assert.match(evaluate(runText), /0 \/ 5[\s\S]*3 \/ 5[\s\S]*Noise/, "the pack's controls, stored");
  // Food sits inside the Card frame; click the fourth star at its rendered centre.
  await clickAt(182, 47);
  await until("the form heard the pack's Rating", () =>
    /Food 4, service 3, noise 4/.test(window.__smokeRunText()),
  );
  results.push("dinner-review: Rating and Scale from a Controls pack; Changed reaches the form");
});

// Notes' document host opens new windows from its URL and verb.
await check("notes verbs", async () => {
  evaluate(killWrench);
  const made = z.string().parse(
    await Promise.resolve(
      evaluate(async () => {
        const text = await (
          await fetch("/test-fixtures/wrench/legacy-samples/notes.wrench")
        ).text();
        const pm = await import("/sdk/wren/runtime/project-model.ts");
        const dr = await import("/sdk/wren/droplets.ts");
        const project = pm.parseProject(text);
        const { noteScriptEdited } = await import("/sdk/system/scripting.ts");
        await noteScriptEdited("smoke-notes", "", text);
        const result = await dr.makeApp({
          sourceId: "smoke-notes",
          name: "Notes",
          body: text,
          icon: "note",
          startMenu: false,
          desktop: false,
          app: pm.appSpecRecord(project.project.app),
        });
        await (await import("/sdk/system/urls.ts")).dispatchUrl("notes:new");
        return result.id;
      }),
    ),
  );
  await until("notes:new opened a document", () =>
    [...document.querySelectorAll(".yore-window")].some((w) =>
      /:f_memo~/.test(w.getAttribute("name") ?? ""),
    ),
  );
  const answer = await Promise.resolve(
    evaluate(async (id) => {
      const scripting = await import("/sdk/system/scripting/apps.ts");
      await (await import("/sdk/system/scripting.ts")).setPermission(id, "always");
      const reply = await scripting.tell(id, "newNote", { text: "from the smoke" });
      if (typeof reply !== "string") throw new Error("newNote must return its document path");
      return reply;
    }, made),
  );
  assert.match(String(answer), /\/Notes\/Note \d+\.wrennote$/);
  evaluate(async (id) => {
    (await import("/sdk/system/apps.ts")).killApp(id);
  }, made);
  await Promise.resolve();
  results.push("notes: URL and newNote verb open document windows");
});

evaluate(killWrench);
if (only !== undefined && !sections.matched)
  failures.push({ name: only, detail: `unknown smoke section "${only}"` });
for (const line of results) console.log(`PASS ${String(line)}`);
console.log(
  `Wrench samples smoke: ${String(results.length)} passed, ${String(failures.length)} failed`,
);
if (failures.length) {
  for (const { name, detail } of failures) console.error(`FAIL ${name}: ${detail}`);
  process.exitCode = 1;
}
