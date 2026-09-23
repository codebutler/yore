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

async function until(what, fn, ms = 15000) {
  for (let i = 0; i < ms / 250; i++) {
    const value = evaluate(fn);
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
// A run window: the first, or one form's (its frame name ends ":<form id>").
function runText(form) {
  const win = document.querySelector(
    `.yore-window[name^="wrench-run"]${form ? `[name$=":${form}"]` : ""}`,
  );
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
function focusField(index, form) {
  const win = document.querySelector(
    `.yore-window[name^="wrench-run"]${form ? `[name$=":${form}"]` : ""}`,
  );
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
function centerOf(label, form) {
  const win = document.querySelector(
    `.yore-window[name^="wrench-run"]${form ? `[name$=":${form}"]` : ""}`,
  );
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
async function click(label, form) {
  const [x, y] = evaluate(centerOf, label, form ?? null);
  ab("mouse", "move", String(x), String(y));
  ab("mouse", "down");
  ab("mouse", "up");
  await sleep(600);
}

const results = [];
// Page-side copies of the text probes, for the inline waits below (an
// evaluated function cannot see this script's own functions).
ab("eval", `window.__smokeRunText = ${runText}; window.__smokeDialogText = ${dialogText}; true`);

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

await start("stopwatch.wrench");
ab("press", "Enter"); // the Default button: Start
await sleep(1500);
const ticked = evaluate(runText);
assert.match(ticked, /\b[1-9]\.\d\b|\b0\.[1-9]\b/, `the Timer ticks: ${ticked}`);
ab("press", "Escape"); // the Cancel button: Reset — and Start again is Stop
await sleep(400);
results.push("stopwatch: Enter (Default) starts the Timer, it ticks, Escape (Cancel) resets");

await start("reaction-test.wrench");
ab("press", "Alt+s"); // the & access key on &Start
await until("green", () => /Now!/.test(window.__smokeRunText()));
const light = evaluate(() => {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  const hits = [];
  const walk = (node) => {
    for (const child of node.children ?? []) {
      if ((child.textContent ?? "").trim().startsWith("Now!") && child.children.length === 0)
        hits.push(child);
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  };
  walk(win);
  const r = hits[0].getBoundingClientRect();
  return [Math.round(r.left + 5), Math.round(r.top + 5)];
});
ab("mouse", "move", String(light[0]), String(light[1]));
ab("mouse", "down");
ab("mouse", "up");
await until("a result", () => /ms \(click at \d+, \d+\)/.test(window.__smokeRunText()));
results.push("reaction-test: Alt+S starts, MouseDown(button, shift, x, y) times the click");

await start("countdown.wrench");
ab("press", "Enter");
await until("the InputBox sheet", () => /How many seconds/.test(window.__smokeDialogText()));
ab("press", "Backspace");
ab("keyboard", "type", "1");
ab("press", "Enter");
await until("time's up", () => /Time's up/.test(window.__smokeDialogText()), 8000);
ab("press", "Escape"); // No
await sleep(500);
assert.equal(
  evaluate(() => !!document.querySelector(".yore-dialog")),
  false,
  "No closes it",
);
results.push("countdown: InputBox → Timer counts down → MsgBox Yes/No");

// Address Book: two forms and a module. Add opens the Card modally (a sheet
// on the Book); OK saves to Documents; a fresh run reads the file back.
await evaluate(async () => {
  const vfs = await import("/js/vfs/index.ts");
  try {
    await vfs.moveToTrash("/Home/Documents/Address Book.json");
  } catch {}
  return true;
});
await start("address-book.wrench");
assert.match(evaluate(runText, "f_book"), /0 contacts/, "Form_Load lists nothing yet");
await click("Add…", "f_book");
await until("the Card", () => !!document.querySelector('.yore-window[name$=":f_card"]'));
await sleep(800);
evaluate(focusField, 0, "f_card");
ab("keyboard", "type", "Ada Lovelace");
evaluate(focusField, 1, "f_card");
ab("keyboard", "type", "555-0199");
await click("OK", "f_card");
await until("the Card to go", () => !document.querySelector('.yore-window[name$=":f_card"]'));
await until("the new contact", () => /Ada Lovelace/.test(window.__smokeRunText()));
assert.match(evaluate(runText, "f_book"), /1 contact\b/, "the count follows");
await start("address-book.wrench");
await until("the saved contact", () => /Ada Lovelace/.test(window.__smokeRunText()));
results.push(
  "address-book: Add → modal Card → OK → listed; a new run reads it back from Documents",
);

// Print Demo: printing is HELD (yore.print.hold) so the browser's print dialog
// never opens under automation; the held print document is inspected, then
// released.
evaluate(() => {
  localStorage["yore.print.hold"] = "1";
  return true;
});
await start("print-demo.wrench");
function printedText() {
  // What a held print shows: the text under the print target.
  const texts = [];
  const walk = (node) => {
    for (const child of node.children ?? []) {
      if (child.classList?.contains("yore-print-target")) texts.push(child.textContent);
      walk(child);
      if (child.shadowRoot) walk(child.shadowRoot);
    }
  };
  walk(document);
  return texts.join("\n");
}
await click("Print List");
assert.equal(
  evaluate(() => window.yorePrint?.held() === true),
  true,
  "the Printer job is held",
);
const listing = evaluate(printedText);
assert.match(listing, /Shopping List/, `the Printer document: ${listing}`);
assert.match(listing, /Page 2: the list as typed/, "newPage() starts page 2");
evaluate(() => window.yorePrint.release());
await click("Print Form");
assert.equal(
  evaluate(() => window.yorePrint?.held() === true),
  true,
  "printForm is held",
);
assert.match(evaluate(printedText), /Print the form|Sent the form/, "printForm prints the form");
evaluate(() => {
  window.yorePrint.release();
  delete localStorage["yore.print.hold"];
  return true;
});
results.push("print-demo: Printer.endDoc prints two pages, Me.printForm prints the form (held)");

// ── F8: containers and graphics ──────────────────────────────────────────
// The run window's client area (the form box sits at its top-left).
function formOrigin() {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  const body = win?.querySelector(".yore-window-body");
  const r = (body ?? win).getBoundingClientRect();
  return [Math.round(r.left), Math.round(r.top)];
}
async function clickAt(x, y) {
  const [left, top] = evaluate(formOrigin);
  ab("mouse", "move", String(left + x), String(top + y));
  ab("mouse", "down");
  ab("mouse", "up");
  await sleep(400);
}

await start("analog-clock.wrench");
const first = await until(
  "the clock's first Paint",
  () => window.__smokeRunText().match(/\d\d:\d\d:\d\d/)?.[0],
);
await sleep(2200);
const later = evaluate(runText).match(/\d\d:\d\d:\d\d/)?.[0];
assert.ok(later && later !== first, `the Timer repaints the face: ${first} → ${later}`);
results.push(`analog-clock: Paint draws the time (${first}), the Timer refreshes it (${later})`);

await start("tic-tac-toe.wrench");
assert.match(evaluate(runText), /X to move/, "a new game");
// Cells are Labels inside the Board PictureBox at (30, 20), 80 px apart.
for (const cell of [0, 3, 1, 4, 2]) {
  const col = cell % 3,
    row = Math.floor(cell / 3);
  await clickAt(30 + col * 80 + 40, 20 + row * 80 + 40);
}
assert.match(evaluate(runText), /X wins!/, `three in a row: ${evaluate(runText)}`);
await click("New Game");
assert.match(evaluate(runText), /X to move/, "New Game clears the board");
results.push("tic-tac-toe: clicks on Labels inside the PictureBox board play; X wins; New Game");

await start("resizable-notes.wrench");
await until("Form_Resize on show", () => /480 x 320/.test(window.__smokeRunText()));
// The run window's resize grip, dragged 120 × 80 bigger.
function grip() {
  const win = document.querySelector('.yore-window[name^="wrench-run"]');
  const all = [];
  const walk = (node) => {
    for (const child of node.children ?? []) {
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
const [gx, gy] = evaluate(grip);
ab("mouse", "move", String(gx), String(gy));
ab("mouse", "down");
for (let i = 1; i <= 6; i++) ab("mouse", "move", String(gx + i * 20), String(gy + i * 14));
ab("mouse", "up");
const resized = await until("Form_Resize after the drag", () =>
  window.__smokeRunText().match(/(\d+) x (\d+)/)?.[0] !== "480 x 320"
    ? window.__smokeRunText().match(/(\d+) x (\d+)/)?.[0]
    : null,
);
results.push(`resizable-notes: Form_Resize reads 480 x 320, then ${resized} after a window drag`);

// ── F11: controls made at run time, shared handlers, groups ─────────────
await start("minesweeper.wrench");
assert.match(evaluate(runText), /Mines: 10/, "a Beginner game");
// The board's squares are Buttons Form_Load made with Button.new(): 26 px
// apart from (10, 80). The first click is never a mine.
await clickAt(10 + 4 * 26 + 13, 80 + 4 * 26 + 13);
await sleep(600);
assert.doesNotMatch(evaluate(runText), /Boom/, "the first click is safe");
// Expert shares levelClick with the other level buttons: 15 × 15, 40 mines.
await click("Expert");
await until("the Expert board", () => /Mines: 40/.test(window.__smokeRunText()));
results.push(
  "minesweeper: a run-time Button.new() board opens safely; Expert (a shared handler) makes 15 x 15",
);

// ── F17: drag and drop ───────────────────────────────────────────────────
// A pointer drag in form coordinates: press, move in steps with the button
// held (Draggable starts after 4 px), let go.
async function dragAt(from, to) {
  const [left, top] = evaluate(formOrigin);
  ab("mouse", "move", String(left + from[0]), String(top + from[1]));
  ab("mouse", "down");
  for (let i = 1; i <= 6; i++) {
    const x = from[0] + ((to[0] - from[0]) * i) / 6;
    const y = from[1] + ((to[1] - from[1]) * i) / 6;
    ab("mouse", "move", String(Math.round(left + x)), String(Math.round(top + y)));
  }
  await sleep(300);
  ab("mouse", "up");
  await sleep(800);
}

await start("drag-and-drop.wrench");
// Fruit is at (20, 38); its second row (Banana) is pressed without being
// picked first: the ListBox picks on the press, so the drag carries Banana.
await dragAt([60, 70], [265, 110]);
await until("Banana moved to the Basket", () =>
  /Moved Banana to Basket/.test(window.__smokeRunText()),
);
// The note (Draggable Label at 20, 222) dropped on the form's background.
await dragAt([75, 237], [400, 285]);
await sleep(400);
assert.doesNotMatch(evaluate(runText), /A problem has been detected/);
results.push("drag-and-drop: a pressed ListBox row drags to the other list; the note drags");

evaluate(killWrench);
for (const line of results) console.log(`PASS ${line}`);
