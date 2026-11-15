/** @import { z } from "zod" */
import {
  browserStateSchema,
  restoreSchema,
  closeSchema,
  reopenSchema,
} from "./browser-state-schema.mjs";
// Browser reference only. All browser driving uses the repo-pinned CLI.
// Usage: bun .../browser.mjs --port 8237 --out /private/tmp/glyphs-reference
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { PNG } from "pngjs";
import { inventoryAssets, repository, sha256 } from "./assets.mjs";
import { browserState } from "./browser-state.fixture.mjs";
import { sourceRecord } from "./provenance.mjs";
import { cropPng, deviceRect } from "../../../visual/parity/images.mjs";

const args = process.argv.slice(2);
/** @param {string} name */
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
if (!args.includes("--port") || !args.includes("--out"))
  throw new Error("Required: --port <scoped dev-server port> --out <scratch directory>");
const outputArg = arg("--out");
if (!outputArg) throw new Error("Missing --out value");
const out = resolve(outputArg);
if (out === repository || out.startsWith(repository + "/"))
  throw new Error("Evidence must be outside the checkout");
mkdirSync(out, { recursive: true });
const session = arg("--session") ?? `pc-glyphs-acceptance-${String(process.pid)}`;
/** @type {{argv:string[]}[]} */
const commands = [];
/** @type {unknown[]} */
const checkpoints = [];
const assets = inventoryAssets();
writeFileSync(join(out, "assets.json"), JSON.stringify(assets, null, 2) + "\n");
/** @type {Record<string,unknown> & {runtime:string,result:string,url:string,limitations:string[]}} */
const evidence = {
  schema: 1,
  runtime: "browser-dom-reference",
  source: sourceRecord(),
  startedAt: new Date().toISOString(),
  bunVersion: process.versions.bun,
  assetSha256: assets.sha256,
  browserDriver: "agent-browser@0.38.2",
  session,
  url: `http://127.0.0.1:${String(arg("--port"))}/?user=GlyphsAcceptance&saver=0&welcome=0`,
  commands,
  checkpoints,
  limitations: [],
  result: "running",
};
/** @param {...string} argv */
function browser(...argv) {
  commands.push({ argv: ["bunx", "agent-browser", "--session", session, ...argv] });
  return execFileSync("bunx", ["agent-browser", "--session", session, ...argv], {
    cwd: repository,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}
/** @param {string} code @returns {unknown} */
const evaluate = (code) => JSON.parse(browser("eval", "-b", Buffer.from(code).toString("base64")));
const rawState = () => browserStateSchema.parse(evaluate(`(${browserState.toString()})()`));
const state = () => {
  const value = rawState();
  if (!value.mounted) throw new Error("Glyphs window is missing");
  return value;
};
const wait = (ms = 300) => browser("wait", String(ms));
/** @param {unknown} condition @param {string} message @returns {asserts condition} */
function check(condition, message) {
  if (!condition) throw new Error(message);
}
/** @param {string} name */
function capture(name) {
  const snapshot = rawState();
  const image = `${name}.png`;
  browser("mouse", "move", "950", "700");
  browser("screenshot", join(out, image));
  const bytes = readFileSync(join(out, image));
  const png = PNG.sync.read(bytes);
  if (snapshot.visible) {
    const crop = cropPng(png, deviceRect(snapshot.frame, png.width / 1000, png));
    writeFileSync(join(out, `${name}-window.png`), PNG.sync.write(crop));
  }
  checkpoints.push({ name, ...snapshot, image, imageSha256: sha256(bytes) });
  return snapshot;
}
/** @param {string} name */
function captureMounted(name) {
  const value = capture(name);
  check(value.mounted, "Glyphs window is missing");
  return value;
}
/** @param {{left:number,top:number,width:number,height:number} | undefined | null} rect */
function clickRect(rect) {
  check(rect && rect.width > 0 && rect.height > 0, "Missing input target geometry");
  browser(
    "mouse",
    "move",
    String(Math.round(rect.left + rect.width / 2)),
    String(Math.round(rect.top + rect.height / 2)),
  );
  browser("mouse", "down");
  browser("mouse", "up");
  wait();
}
/** @param {string} label */
function category(label) {
  clickRect(state().sidebar.find((row) => row.label === label)?.rect);
}
/** @param {string} value */
function filter(value) {
  browser("find", "role", "textbox", "fill", value, "--name", "Filter by name…");
  wait(250);
}
function blurSearch() {
  // A tile click activates the app and moves real focus out of the field.
  clickRect(state().tiles[0]?.rect);
}
try {
  browser(
    "--args",
    "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader",
    "open",
    evidence.url,
  );
  browser("set", "viewport", "1000", "800");
  browser("wait", "--fn", "navigator.serviceWorker.controller !== null");
  evaluate(
    "(async()=>{const apps=await import('/sdk/system/apps.ts');const deadline=performance.now()+20000;while(!apps.APPS.glyphs){if(performance.now()>deadline)throw new Error('Glyphs registry did not become ready');await new Promise(resolve=>setTimeout(resolve,100));}return true})()",
  );
  evaluate(
    "(async()=>{await (await import('/scripts/e2e/agent-open.ts')).agentOpen({app:'glyphs'});await document.fonts.ready;return true})()",
  );
  wait(1500);
  evaluate(
    `(()=>{const sheet=new CSSStyleSheet();sheet.replaceSync('*{animation:none!important;transition:none!important}');document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet];for(const element of document.querySelectorAll('*'))if(element.shadowRoot)element.shadowRoot.adoptedStyleSheets=[...element.shadowRoot.adoptedStyleSheets,sheet];return true})()`,
  );
  const initial = captureMounted("initial");
  check(initial.visible && initial.tiles.length > 0, "Glyphs must paint a nonempty grid");
  check(
    initial.status.includes(`${String(assets.total)} icons`),
    "Corpus total differs from disk inventory",
  );
  check(initial.sidebar.length === assets.sets.length + 1, "Missing populated sidebar category");
  check(initial.fonts.includes("VT323"), "Real UI font did not load");
  check(
    initial.tiles.every((tile) => tile.path),
    "A tile has no real SVG source",
  );

  category("Noun Project");
  clickRect(state().tiles[0]?.rect);
  const credit = captureMounted("attribution");
  check(
    credit.status.includes("CC BY 3.0") && credit.tiles.some((tile) => tile.selected),
    "Selection attribution missing",
  );
  clickRect(credit.tiles.find((tile) => tile.selected)?.rect);
  check(!state().tiles.some((tile) => tile.selected), "Clicking a selected tile must deselect it");

  category("Dotto Emoji");
  wait(800);
  clickRect(state().tiles[0]?.rect);
  const emoji = captureMounted("emoji");
  check(
    emoji.status.includes("U+") && emoji.tiles.some((tile) => tile.imageLoaded),
    "Real emoji image/codepoints missing",
  );
  category("Cursors");
  wait(500);
  check(
    captureMounted("cursors").tiles.some((tile) => tile.imageLoaded),
    "Color cursor images missing",
  );

  category("Icons v2");
  filter("arrow");
  const filtered = captureMounted("filtered");
  const expected = assets.pairs.filter(
    (pair) => pair.setId === "pixelarticons" && pair.file.includes("arrow"),
  );
  const iconSet = assets.sets.find((set) => set.id === "pixelarticons");
  check(iconSet, "Missing Icons v2 inventory");
  const setTotal = iconSet.count;
  check(
    filtered.status.includes(
      `${String(expected.length)} of ${String(setTotal)} icons match "arrow"`,
    ),
    "Debounced filter count mismatch",
  );
  check(
    filtered.tiles.length > 0 && filtered.tiles.every((tile) => tile.path.includes("arrow")),
    "Filter did not update tiles",
  );
  filter("zzzz-no-such-glyph");
  const empty = captureMounted("empty");
  check(
    empty.tiles.length === 0 && empty.status.includes("0 of"),
    "No-match filter must empty the grid",
  );
  filter("");
  blurSearch();
  const keys = ["Home", "ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "End"];
  for (const key of keys) {
    browser("press", key);
    wait();
    const next = captureMounted(`key-${key.toLowerCase()}`);
    check(
      next.tiles.some((tile) => tile.selected),
      `${key} must reveal a selected tile`,
    );
  }
  const last = assets.pairs.filter((pair) => pair.setId === "pixelarticons").at(-1);
  check(last, "Missing last model item");
  check(
    state().tiles.some((tile) => tile.selected && tile.path === last.path),
    "End must select last model item",
  );
  browser("press", "Home");
  wait();
  const beforeScroll = state();
  check(beforeScroll.grid, "Missing scroll grid");
  browser(
    "mouse",
    "move",
    String(Math.round(beforeScroll.grid.left + beforeScroll.grid.width / 2)),
    String(Math.round(beforeScroll.grid.top + beforeScroll.grid.height / 2)),
  );
  browser("mouse", "wheel", "540");
  wait();
  const afterWheel = state();
  check(afterWheel.grid, "Missing scroll grid after wheel input");
  if (afterWheel.grid.scrollTop <= beforeScroll.grid.scrollTop) {
    evidence.limitations.push(
      "agent-browser 0.38.2 mouse wheel targets client (0,0) after mouse move; browser scroll reference uses grid.scrollBy, not wheel acceptance",
    );
    evaluate(
      `(()=>{const root=document.querySelector('.yore-window[app="glyphs"] .yore-window-body').shadowRoot;const grid=[...root.querySelectorAll('*')].find(node=>node.style.overflow==='auto');grid.scrollBy(0,540);return true})()`,
    );
    wait();
  }
  const scrolled = captureMounted("scrolled");
  check(scrolled.grid, "Missing scroll grid after scroll");
  check(
    scrolled.grid.scrollTop > beforeScroll.grid.scrollTop,
    "Scroll did not move the real virtualized grid",
  );

  const frame = state().frame;
  browser(
    "mouse",
    "move",
    String(frame.left + frame.width - 3),
    String(frame.top + frame.height - 3),
  );
  browser("mouse", "down");
  browser(
    "mouse",
    "move",
    String(frame.left + frame.width + 97),
    String(frame.top + frame.height + 57),
  );
  browser("mouse", "up");
  wait();
  const resized = captureMounted("resized");
  check(
    resized.frame.width > frame.width && resized.frame.height > frame.height,
    "Window resize did not change geometry",
  );
  check(resized.tiles.length > 0, "Resize lost grid contents");
  evaluate(
    "(async()=>{const apps=await import('/sdk/system/apps.ts');globalThis.glyphsAcceptanceLifetime={instance:await apps.loadAppModule('glyphs'),signal:apps.getProc('glyphs').signal};return true})()",
  );
  // Normal UI minimization retains the process. It is distinct from
  // toolkitApp.hide(), whose desktop close settlement can retire a process.
  browser("click", '.yore-window[app="glyphs"] .yore-minimize');
  wait(700);
  const minimized = captureMounted("minimized");
  check(!minimized.visible, "Minimize must retain the mounted window");
  browser("find", "role", "button", "click", "--name", "Glyphs", "--exact");
  wait();
  const restored = captureMounted("restored");
  check(restored.visible && restored.tiles.length > 0, "Taskbar restore must reveal the grid");
  check(restored.status === resized.status, "Minimize/restore lost selected state");
  const lifecycle = {
    ...restoreSchema.parse(
      evaluate(
        "(async()=>{const apps=await import('/sdk/system/apps.ts');return {minimizeRestore:{sameInstance:globalThis.glyphsAcceptanceLifetime.instance===await apps.loadAppModule('glyphs'),sameProcess:globalThis.glyphsAcceptanceLifetime.signal===apps.getProc('glyphs').signal}}})()",
      ),
    ),
    close: /** @type {z.infer<typeof closeSchema> | undefined} */ (undefined),
    reopen: /** @type {z.infer<typeof reopenSchema> | undefined} */ (undefined),
  };
  evidence.lifecycle = lifecycle;
  check(
    lifecycle.minimizeRestore.sameInstance && lifecycle.minimizeRestore.sameProcess,
    "Minimize/restore replaced the app lifetime",
  );
  browser("click", '.yore-window[app="glyphs"] .yore-close');
  wait(1000);
  check(!capture("closed").mounted, "Close must retire the last-window app");
  const closed = closeSchema.parse(
    evaluate(
      "(async()=>{const apps=await import('/sdk/system/apps.ts');return {processGone:!apps.listRunningProcesses().some(row=>row.id==='glyphs'),signalAborted:globalThis.glyphsAcceptanceLifetime.signal.aborted,windows:apps.appWindows('glyphs').length}})()",
    ),
  );
  lifecycle.close = closed;
  check(closed.processGone && closed.windows === 0, "Close left a live process/window");
  evaluate(
    "(async()=>{await (await import('/sdk/system/apps.ts')).openApp('glyphs');return true})()",
  );
  wait();
  const reopened = captureMounted("reopened");
  check(
    reopened.visible && reopened.status.includes(`${String(assets.total)} icons`),
    "Reopen must load a fresh nonempty app",
  );
  const reopenedLifetime = reopenSchema.parse(
    evaluate(
      "(async()=>{const apps=await import('/sdk/system/apps.ts');return {freshInstance:globalThis.glyphsAcceptanceLifetime.instance!==await apps.loadAppModule('glyphs'),freshProcess:globalThis.glyphsAcceptanceLifetime.signal!==apps.getProc('glyphs').signal}})()",
    ),
  );
  lifecycle.reopen = reopenedLifetime;
  check(
    reopenedLifetime.freshInstance && reopenedLifetime.freshProcess,
    "Close/reopen reused a retired lifetime",
  );
  evaluate(
    "(async()=>{await (await import('/sdk/system/apps.ts')).killApp('glyphs');delete globalThis.glyphsAcceptanceLifetime;return true})()",
  );
  wait();
  check(!capture("disposed").mounted, "Quit must remove the real window");
  evidence.result = "passed";
} catch (error) {
  evidence.result = "failed";
  evidence.error = String(error);
  try {
    capture("failure");
  } catch {
    /* Preserve the original failure. */
  }
  throw error;
} finally {
  try {
    evidence.console = browser("console", "--json");
  } catch {
    /* Browser may have exited. */
  }
  if (!args.includes("--keep-open")) browser("close");
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(join(out, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    JSON.stringify({
      runtime: evidence.runtime,
      result: evidence.result,
      out,
      checkpoints: checkpoints.length,
    }),
  );
}
