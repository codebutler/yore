#!/usr/bin/env node
import { z } from "zod";
import { geckoPointerSchema, geckoRectSchema } from "./lib/gecko-report-schemas.mjs";
const environmentSchema = z.looseObject({
  ua: z.string(),
  dpr: z.number(),
  composited: z.boolean(),
  screen: z.boolean(),
});
const statsSchema = z.looseObject({
  hostPaints: z.number(),
  presents: z.number(),
  lastPresent: z.number(),
  resizes: z.number(),
});
// Real pixel verification: input state alone cannot detect a stale window bitmap.
// node scripts/e2e/surf-gecko-repaint-probe.mjs BASE POINTER_JSON OUTPUT [baseline]
// GECKO_PROBE_COMPOSITOR=0 checks direct presentation; default tests nested hosts.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { PNG } from "pngjs";
const [base, pointerPath, output, mode] = process.argv.slice(2);
if (!base || !pointerPath || !output) throw Error("Pass BASE POINTER_JSON OUTPUT [baseline]");
const baseline = mode === "baseline";
const composited = process.env.GECKO_PROBE_COMPOSITOR !== "0";
// Keep the launch identity stable on every CLI call. An inherited args value
// otherwise replaces the opening command's flags and can reset to about:blank.
const browserArgs = [
  process.env.AGENT_BROWSER_ARGS,
  `${composited ? "--enable-features" : "--disable-features"}=CanvasDrawElement`,
]
  .filter(Boolean)
  .join(",");
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "repaint"], {
  encoding: "utf8",
});
if (scope.status !== 0) throw Error(scope.stderr);
const session = `${scope.stdout.trim()}-${String(process.pid)}`;
const pointer = geckoPointerSchema.parse(JSON.parse(readFileSync(pointerPath, "utf8")));
const fixture = readFileSync(new URL("./fixtures/gecko-repaint.html", import.meta.url), "utf8");
/** @type {Record<string,unknown>&{session:string,image:z.infer<typeof geckoPointerSchema>["image"],baseline:boolean,composited:boolean,checks:{name:string,ok:boolean,detail?:unknown}[],samples:{name:string,mismatches:number,total:number,stats:unknown}[],errors:string[],environment?:z.infer<typeof environmentSchema>,startingViewport?:z.infer<typeof geckoRectSchema>,startingResizes?:number}} */
const report = {
  session,
  image: pointer.image,
  baseline,
  composited,
  checks: [],
  samples: [],
  errors: [],
};
mkdirSync(output, { recursive: true });
/** @param {string[]} args @param {string} [input] */
function cmd(args, input) {
  const result = spawnSync(cli, ["--session", session, "--pin-tab", ...args], {
    input,
    env: { ...process.env, AGENT_BROWSER_ARGS: browserArgs },
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw Error(result.stderr || result.stdout || String(result.error));
  return result.stdout.trim();
}
/** @param {string} code @returns {unknown} */
function ev(code) {
  const result = z
    .looseObject({
      success: z.boolean(),
      data: z
        .looseObject({
          result: z.unknown().optional(),
          lifecycle: z
            .looseObject({
              relaunchedBrowser: z.boolean().optional(),
              restartedBackground: z.boolean().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .parse(JSON.parse(cmd(["--json", "eval", "--stdin"], code)));
  if (!result.success) throw Error(JSON.stringify(result));
  if (!result.data) throw new Error("agent-browser evaluation omitted its data envelope");
  if (result.data.lifecycle?.relaunchedBrowser || result.data.lifecycle?.restartedBackground)
    console.log(JSON.stringify({ stage: "driver restart", lifecycle: result.data.lifecycle }));
  return result.data.result;
}
/** @param {string} code @returns {unknown} */
function doc(code) {
  return /** @type {unknown} */ (
    JSON.parse(
      z
        .string()
        .parse(ev(`geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify(${code})`)})`)),
    )
  );
}
/** @param {number} ms */
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** @param {()=>unknown} fn @param {number} [timeout] */
async function until(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = fn();
    if (value) return value;
    await pause(250);
  }
  throw Error("Timed out waiting for repaint probe state");
}
/** @param {string} name @param {unknown} ok @param {unknown} [detail] */
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.errors.push(name);
}
/** @param {string} selector */
function geometry(selector) {
  const rect = geckoRectSchema.parse(
    doc(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`),
  );
  const host = geckoRectSchema.parse(
    ev("geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"),
  );
  return { rect, host };
}
/** @param {number} x @param {number} y */
function mouse(x, y) {
  cmd(["mouse", "move", String(Math.round(x)), String(Math.round(y))]);
}
/** @param {string} selector */
function click(selector) {
  const { rect: r, host: h } = geometry(selector);
  mouse(h.x + r.x + r.width / 2, h.y + r.y + r.height / 2);
  cmd(["mouse", "down", "left"]);
  cmd(["mouse", "up", "left"]);
}
/** @param {string} name @param {string} selector */
async function sample(name, selector) {
  await pause(700);
  const { rect: r, host: h } = geometry(selector);
  cmd(["screenshot", `${String(output)}/${name}.png`]);
  // A worker-transferred OffscreenCanvas placeholder cannot answer toDataURL()
  // on the page thread; compare pixels when readable and always record stats.
  const dataUrl = z
    .string()
    .nullable()
    .parse(ev("(()=>{try{return geckoProbeEngine.canvas.toDataURL()}catch{return null}})()"));
  const stats = ev(
    "({hostPaints:repaintStats.hostPaints,presents:geckoProbeEngine.presents,lastPresent:geckoProbeEngine.presents,resizes:geckoProbeEngine.resizes})",
  );
  if (dataUrl === null) {
    const state = { name, mismatches: 0, total: 0, transferredCanvas: true, stats };
    report.samples.push(state);
    return state;
  }
  const payload = dataUrl.split(",").at(1);
  if (payload === undefined) throw new Error("Gecko canvas data URL has no encoded pixels");
  const raw = PNG.sync.read(Buffer.from(payload, "base64"));
  const screen = PNG.sync.read(readFileSync(`${String(output)}/${name}.png`));
  if (!report.environment) throw new Error("Repaint environment was not initialized");
  const scale = report.environment.dpr;
  if (raw.width !== Math.round(h.width * scale)) throw Error("Unexpected canvas scale");
  let mismatches = 0,
    total = 0;
  for (let y = Math.ceil(r.y * scale); y < Math.floor((r.y + r.height) * scale); y++) {
    for (let x = Math.ceil(r.x * scale); x < Math.floor((r.x + r.width) * scale); x++) {
      if (x < 0 || y < 0 || x >= raw.width || y >= raw.height)
        throw Error("Probe region is clipped");
      const p = (y * raw.width + x) * 4,
        q = ((y + Math.round(h.y * scale)) * screen.width + x + Math.round(h.x * scale)) * 4;
      if ([0, 1, 2].some((c) => Math.abs(raw.data[p + c] - screen.data[q + c]) > 8)) mismatches++;
      total++;
    }
  }
  const state = { name, mismatches, total, stats };
  report.samples.push(state);
  // A blinking one-pixel caret may move between captures. Whole missing text,
  // selection, or focus borders exceed this allowance.
  if (!baseline)
    check(
      `${name}: visible pixels match the engine`,
      mismatches <= Math.min(64 * scale, total * 0.02),
      state,
    );
  return state;
}
try {
  cmd(["--args", browserArgs, "open", `${base}/?user=RepaintProbe&saver=0&welcome=0&mocknet=1`]);
  cmd(["set", "viewport", "1280", "900"]);
  await until(() =>
    ev(
      "!!navigator.serviceWorker?.controller && !!document.querySelector('.yore-taskbar,#yore-taskbar')",
    ),
  );
  report.environment = environmentSchema.parse(
    ev(
      `import('/sdk/platform/renderer/dom/compositor.ts').then(c=>({ua:navigator.userAgent,dpr:devicePixelRatio,composited:c.hostsEnabled(),screen:!!c.screenHost()}))`,
    ),
  );
  check(
    "requested compositor path is active",
    report.environment.composited === composited,
    report.environment,
  );
  ev(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer, fixture, isoUrl: process.env.GECKO_PROBE_ISO_URL })}))`,
  );
  await until(
    () =>
      ev(
        `(async()=>{const e=globalThis.geckoProbeEngine;return !!e?.cmd && await e.evalChrome('document.title')==='Gecko repaint probe'})()`,
      ),
    120000,
  );
  ev(
    `(async()=>{const c=await import('/sdk/platform/renderer/dom/compositor.ts');globalThis.repaintStats={hostPaints:0};if(c.hostsEnabled())globalThis.stopRepaintTrace=c.onWindowHostPainted(document.querySelector('.yore-window[app="surf"]'),()=>repaintStats.hostPaints++);return true})()`,
  );
  await pause(2000);
  report.startingViewport = geckoRectSchema.parse(
    ev("geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"),
  );
  report.startingResizes = z.number().parse(ev("geckoProbeEngine.resizes"));
  check(
    "frame subscription matches presentation mode",
    ev("typeof geckoProbeEngine.displayPaced==='boolean' && geckoProbeEngine.displayPaced") ===
      composited,
  );
  await sample("initial", "#field");
  click("#field");
  await until(() => doc("document.activeElement.id==='field'"));
  await sample("focused", "#field");
  cmd(["press", "End"]);
  for (const key of ["Space", "U", "P", "D", "A", "T", "E", "D"]) cmd(["press", key]);
  await until(() => doc("document.querySelector('#field').value==='Before UPDATED'"));
  check("input received the typed text", true);
  await sample("typed", "#field");
  click("#area");
  cmd(["press", "Home"]);
  cmd(["press", "Shift+End"]);
  await until(() =>
    doc(
      "document.querySelector('#area').selectionEnd>document.querySelector('#area').selectionStart",
    ),
  );
  await sample("input-selection", "#area");
  const { host: h } = geometry("#text");
  const r = geckoRectSchema.parse(
    doc(
      `(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('#text'));return r.getBoundingClientRect().toJSON()})()`,
    ),
  );
  mouse(h.x + r.x + 2, h.y + r.y + r.height / 2);
  cmd(["mouse", "down", "left"]);
  for (let i = 1; i <= 8; i++)
    mouse(h.x + r.x + 2 + ((r.width - 4) * i) / 8, h.y + r.y + r.height / 2);
  cmd(["mouse", "up", "left"]);
  await until(() => doc("getSelection().toString().length>5"));
  await sample("text-selection", "#text");
  click("#check");
  await until(() => doc("document.querySelector('#check').checked"));
  await sample("checkbox", "#check");
  if (baseline) {
    check(
      "baseline shows stale engine pixels",
      report.samples.some((s) => s.mismatches > 100),
    );
    ev(
      `import('/sdk/platform/renderer/dom/compositor.ts').then(c=>{c.invalidateHostedDescendant(geckoProbeEngine.canvas);return true})`,
    );
    const repaired = await sample("one-invalidation", "#field");
    check("one host invalidation repairs the stale text", repaired.mismatches <= 64);
  } else {
    click("#animate");
    if (composited) await until(() => ev("repaintStats.lastPresent>620"), 120000);
    else await until(() => doc("Number(document.body.dataset.frames)>30"));
    const before = statsSchema.parse(ev("({...repaintStats})"));
    await pause(1500);
    const after = statsSchema.parse(ev("({...repaintStats})"));
    if (composited) {
      check(
        "commits continue beyond startup cap",
        after.lastPresent > before.lastPresent && before.lastPresent > 600,
        { before, after },
      );
      check(
        "autonomous animation repaints without host input",
        after.hostPaints > before.hostPaints,
        { before, after },
      );
    }
    click("#animate");
    await sample("animation-stopped", "#block");
    const e = geckoRectSchema.parse(ev("geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"));
    check(
      "no resize was needed",
      e.width === report.startingViewport.width &&
        e.height === report.startingViewport.height &&
        ev("repaintStats.resizes") === report.startingResizes,
    );
  }
} catch (error) {
  report.errors.push(String(error));
  try {
    report.failureState = ev(
      "({url:location.href,ready:document.readyState,timeOrigin:performance.timeOrigin,engine:!!globalThis.geckoProbeEngine})",
    );
    writeFileSync(`${output}/console.txt`, cmd(["console"]));
    cmd(["screenshot", `${output}/failure.png`]);
  } catch {}
} finally {
  writeFileSync(`${output}/report.json`, JSON.stringify(report, null, 2) + "\n");
  if (process.env.GECKO_PROBE_KEEP_OPEN !== "1") cmd(["close"]);
}
console.log(
  JSON.stringify({ checks: report.checks.length, errors: report.errors, samples: report.samples }),
);
if (report.errors.length) process.exitCode = 1;
