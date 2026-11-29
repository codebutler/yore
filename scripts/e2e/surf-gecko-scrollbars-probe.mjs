#!/usr/bin/env node
import { z } from "zod";
import { geckoPointerSchema, geckoRectSchema } from "./lib/gecko-report-schemas.mjs";
const metricsSchema = z.looseObject({
  root: z.number(),
  nested: z.number(),
  textarea: z.number(),
  frame: z.number(),
  color: z.string(),
});
// Native scrollbars, driven through the pinned agent-browser, with visible chrome.
// BASE POINTER OUTPUT [baseline]; GECKO_PROBE_ISO_URL selects an exact local ISO.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
const [base, pointerPath, output, mode] = process.argv.slice(2);
if (!base || !pointerPath || !output) throw Error("Expected BASE POINTER OUTPUT [baseline]");
const out = resolve(output);
mkdirSync(out, { recursive: true });
const pointer = geckoPointerSchema.parse(JSON.parse(readFileSync(pointerPath, "utf8")));
const fixture = readFileSync(new URL("./fixtures/gecko-scrollbars.html", import.meta.url), "utf8");
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "scrollbars"], {
  encoding: "utf8",
});
if (scope.status) throw Error(scope.stderr);
const session = `${scope.stdout.trim()}-${String(process.pid)}`;
/** @type {Record<string,unknown>&{session:string,mode:string,image:z.infer<typeof geckoPointerSchema>["image"],checks:{name:string,ok:boolean,detail?:unknown}[],errors:string[],metrics?:z.infer<typeof metricsSchema>}} */
const report = { session, mode: mode || "candidate", image: pointer.image, checks: [], errors: [] };
/** @param {string[]} args @param {string} [input] */
function command(args, input) {
  const r = spawnSync(
    cli,
    ["--session", session, "--pin-tab", "--hide-scrollbars", "false", ...args],
    {
      input,
      encoding: "utf8",
      timeout: 180000,
      maxBuffer: 16000000,
      env: { ...process.env, AGENT_BROWSER_ARGS: "--enable-features=CanvasDrawElement" },
    },
  );
  if (r.status) throw Error(r.stderr || r.stdout || String(r.error));
  return r.stdout.trim();
}
/** @param {string} source @returns {unknown} */
function evaluate(source) {
  const r = z
    .looseObject({
      success: z.boolean(),
      data: z.looseObject({ result: z.unknown().optional() }).optional(),
    })
    .parse(JSON.parse(command(["--json", "eval", "--stdin"], source)));
  if (!r.success) throw Error(JSON.stringify(r));
  if (!r.data) throw new Error("agent-browser evaluation omitted its data envelope");
  return r.data.result;
}
/** @param {string} source */
const guest = (source) =>
  evaluate(
    `geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify(${source})`)}).then(JSON.parse)`,
  );
/** @param {number} ms */
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** @param {()=>unknown} fn @param {number} [timeout] */
async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = fn();
    if (result) return result;
    await pause(200);
  }
  throw Error("Timed out waiting for scrollbar state");
}
/** @param {string} name @param {unknown} ok @param {unknown} [detail] */
function check(name, ok, detail) {
  report.phase = name;
  report.checks.push({ name, ok: !!ok, detail });
  console.log(JSON.stringify(report.checks.at(-1)));
  if (!ok) throw Error(name);
}
/** @param {string} name */
const shot = (name) => command(["screenshot", join(out, `${name}.png`)]);
const bounds = () =>
  geckoRectSchema.parse(evaluate("geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"));
/** @param {string} selector */
function rect(selector) {
  const r = geckoRectSchema.parse(
      guest(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`),
    ),
    h = bounds();
  return { x: r.x + h.x, y: r.y + h.y, width: r.width, height: r.height };
}
/** @param {number} x @param {number} y */
function click(x, y) {
  command(["mouse", "move", String(Math.round(x)), String(Math.round(y))]);
  command(["mouse", "down", "left"]);
  command(["mouse", "up", "left"]);
}
async function reset() {
  report.phase = "return to top (one CSS pixel rounding tolerance)";
  guest("(()=>{scrollTo({left:0,top:0,behavior:'instant'});return true})()");
  await until(() => guest("Math.abs(scrollX)<=1 && Math.abs(scrollY)<=1"));
}
function metrics() {
  return metricsSchema.parse(
    guest(
      `(()=>{const r=document.documentElement,n=document.querySelector('#nested'),t=document.querySelector('#text'),f=document.querySelector('#frame').contentWindow;return {root:innerWidth-r.clientWidth,nested:n.offsetWidth-n.clientWidth-2,textarea:t.offsetWidth-t.clientWidth-2,frame:f.innerWidth-f.document.documentElement.clientWidth,color:getComputedStyle(r).scrollbarColor}})()`,
    ),
  );
}
try {
  command(["open", `${base}/?user=Scrollbars&saver=0&welcome=0&mocknet=1`]);
  command(["set", "viewport", "1280", "900"]);
  await until(
    () =>
      evaluate(
        "!!navigator.serviceWorker.controller && !!document.querySelector('.yore-taskbar,#yore-taskbar')",
      ),
    60000,
  );
  evaluate(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer, fixture, isoUrl: process.env.GECKO_PROBE_ISO_URL })}))`,
  );
  await until(
    () =>
      evaluate("!!globalThis.geckoProbeEngine?.cmd") &&
      guest("document.title") === "Gecko scrollbar probe",
    150000,
  );
  await until(
    () => guest("document.querySelector('#frame').contentDocument.readyState") === "complete",
  );
  await pause(1000);
  report.metrics = metrics();
  shot("scrollbars-light-blue");
  if (mode !== "baseline") {
    for (const name of /** @type {( "root"|"nested"|"textarea"|"frame")[]} */ ([
      "root",
      "nested",
      "textarea",
      "frame",
    ]))
      check(`${name} has a 16px gutter`, report.metrics[name] === 16, report.metrics[name]);
    // The fixture sends img-src 'self'. Theme art must come from the engine's
    // CSP-exempt asset host (codebutler/firefox-wasm#17), not data: URLs the
    // policy blocks. Anonymous scrollbar parts are not visible to content, so
    // check the checkbox mark the same sheet draws, then load its URL.
    const art = z
      .string()
      .parse(guest("getComputedStyle(document.querySelector('#check')).backgroundImage"));
    check("theme art is served from the engine's asset host", art.includes("resource://"), art);
    guest(
      `(()=>{const i=new Image();window.artLoad='pending';i.onload=()=>artLoad='load';i.onerror=()=>artLoad='error';i.src=${JSON.stringify(art.replace(/^url\("(.*)"\)$/, "$1"))};return true})()`,
    );
    const load = await until(() => {
      const value = z.string().parse(guest("artLoad"));
      return value !== "pending" && value;
    });
    check("theme art loads under the page's img-src 'self'", load === "load", load);
    // Very long pages still need a usable minimum-length thumb. Inspect this
    // screenshot alongside the normal-height fixture; anonymous native parts
    // are not exposed through content DOM geometry APIs.
    guest("(()=>{document.body.style.minHeight='100000px';return true})()");
    await pause(500);
    shot("scrollbars-long-page");
    guest("(()=>{document.body.style.minHeight='';return true})()");
    await pause(500);
    let h = bounds();
    click(h.right - 8, h.bottom - 24);
    await until(() => guest("scrollY > 0"));
    check("page down arrow scrolls", true, guest("scrollY"));
    await reset();
    click(h.right - 24, h.bottom - 8);
    await until(() => guest("scrollX > 0"));
    check("page right arrow scrolls", true, guest("scrollX"));
    await reset();
    command(["mouse", "move", String(Math.round(h.right - 8)), String(Math.round(h.y + 35))]);
    command(["mouse", "down", "left"]);
    command(["mouse", "move", String(Math.round(h.right - 8)), String(Math.round(h.y + 135))]);
    command(["mouse", "up", "left"]);
    await until(() => guest("scrollY > 100"));
    check("page thumb dragging scrolls", true, guest("scrollY"));
    await reset();
    for (const selector of ["#nested", "#text"]) {
      const r = rect(selector);
      click(r.x + r.width - 9, r.y + r.height - 25);
      await until(() => guest(`document.querySelector('${selector}').scrollTop > 0`));
      check(`${selector} down arrow scrolls its content`, true);
      check(`${selector} leaves the page in place`, guest("Math.abs(scrollY)<=1"));
    }
    const f = rect("#frame");
    click(f.x + f.width - 9, f.y + f.height - 25);
    await until(() => guest("document.querySelector('#frame').contentWindow.scrollY>0"));
    check("embedded document arrow scrolls its content", true);
    // CLI scroll is delivered at (0,0); the documented agent-browser stream
    // accepts explicit wheel coordinates (also used by surf-gecko-probe.mjs).
    evaluate(
      "globalThis.scrollbarWheels=0;geckoProbeEngine.canvas.addEventListener('wheel',()=>scrollbarWheels++,{passive:true});true",
    );
    const stream = z
      .looseObject({
        data: z.looseObject({ enabled: z.boolean(), port: z.number().nullable().optional() }),
      })
      .parse(JSON.parse(command(["--json", "stream", "status"]))).data;
    if (!stream.enabled) throw Error("agent-browser input stream is not enabled");
    const socket = new WebSocket(`ws://127.0.0.1:${String(stream.port)}/?pacing=ack&maxFps=1`);
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(Error("Browser stream timeout"));
        }, 5000);
        socket.onopen = () => {
          clearTimeout(timeout);
          resolve();
        };
        socket.onerror = () => {
          clearTimeout(timeout);
          reject(Error("Browser stream failed"));
        };
      });
      socket.send(
        JSON.stringify({
          type: "input_mouse",
          eventType: "mouseWheel",
          x: h.x + 480,
          y: h.y + 70,
          deltaX: 0,
          deltaY: 250,
        }),
      );
      await until(() => evaluate("scrollbarWheels>0") && guest("scrollY>0"));
      check("wheel scrolling still works", true, guest("scrollY"));
    } finally {
      socket.close();
    }
    await reset();
    click(h.x + 450, h.y + 40);
    command(["press", "PageDown"]);
    await until(() => guest("scrollY>0"));
    check("keyboard page scrolling still works", true);
    await reset();
    report.phase = "dark-purple theme update";
    command(["set", "media", "dark"]);
    evaluate("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('purple'), true))");
    await until(() => metrics().color.includes("185, 145, 255"));
    await pause(500);
    shot("scrollbars-dark-purple");
    check("live dark-purple accent reaches the native page", true, metrics());
    report.phase = "green accent update";
    evaluate("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('green'), true))");
    await until(() => metrics().color.includes("115, 215, 155"));
    await pause(500);
    shot("scrollbars-dark-green");
    check("live accent change preserves scrollbar geometry", metrics().root === 16, metrics());
    guest("(()=>{document.documentElement.style.scrollbarWidth='none';return true})()");
    await until(() => metrics().root === 0);
    check("page-authored scrollbar-width:none is respected", true);
    guest(
      "(()=>{document.documentElement.style.scrollbarWidth='';document.querySelector('#nested').style.overflow='hidden';return true})()",
    );
    await until(() => metrics().root === 16 && metrics().nested === 0);
    check("page-authored overflow:hidden is respected", true);
  }
} catch (error) {
  report.errors.push(String(error));
  try {
    shot("failure");
    report.snapshot = command(["snapshot"]);
    report.failureState = guest(
      "({x:scrollX,y:scrollY,color:getComputedStyle(document.documentElement).scrollbarColor})",
    );
  } catch {}
} finally {
  try {
    writeFileSync(join(out, "console.txt"), command(["console"]));
  } catch {}
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  if (!process.env.GECKO_PROBE_KEEP_OPEN)
    try {
      command(["close"]);
    } catch {}
}
if (report.errors.length) process.exitCode = 1;
