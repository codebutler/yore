#!/usr/bin/env node
import { z } from "zod";
import {
  geckoPointerSchema,
  geckoRectSchema,
  geckoPointSchema,
} from "./lib/gecko-report-schemas.mjs";
const stateSchema = z.looseObject({
  workers: z.number(),
  aliveWorkers: z.number(),
  lastWorkerTerminationAt: z.number(),
  destroyStartedAt: z.number().nullable(),
  destroyReturnedAt: z.number().nullable(),
  module: z.boolean(),
  startingModule: z.boolean(),
  scriptUrl: z.boolean(),
  sockets: z.number(),
  queue: z.number(),
  destroyed: z.boolean(),
  settled: z.boolean(),
});
// Real-engine resource lifetime checks. All browser control uses the pinned CLI.
// BASE POINTER OUT [baseline]. Baseline records the leak without asserting cleanup.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";

const [base, pointerPath, output, mode] = process.argv.slice(2);
if (!base || !pointerPath || !output) throw Error("Expected BASE POINTER OUT [baseline]");
const out = resolve(output);
mkdirSync(out, { recursive: true });
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "lifecycle"], {
  encoding: "utf8",
});
if (scope.status !== 0) throw Error(scope.stderr);
const session = `${scope.stdout.trim()}-${String(process.pid)}`;
const pointer = geckoPointerSchema.parse(JSON.parse(readFileSync(pointerPath, "utf8")));
const fixture = readFileSync(new URL("./fixtures/gecko-pickers.html", import.meta.url), "utf8");
const browserArgs = [process.env.AGENT_BROWSER_ARGS, "--js-flags=--expose-gc"]
  .filter(Boolean)
  .join(",");
/** @type {Record<string,unknown>&{session:string,image:z.infer<typeof geckoPointerSchema>["image"],checks:{name:string,ok:boolean,detail?:unknown}[],errors:string[]}} */
const report = {
  session,
  image: { ...pointer.image, url: process.env.GECKO_PROBE_ISO_URL || pointer.image.url },
  checks: [],
  errors: [],
};
/** @param {string} name */
function stage(name) {
  const detail = z
    .record(z.string(), z.unknown())
    .parse(
      evaluate(
        "({url:location.href,timeOrigin:performance.timeOrigin,probe:!!globalThis.lifecycleProbe,ready:document.readyState,importEvents:globalThis.lifecycleProbe?.importEvents||[]})",
      ),
    );
  console.log(JSON.stringify({ stage: name, ...detail }));
}
/** @param {string[]} args @param {string} [input] */
function command(args, input) {
  const r = spawnSync(cli, ["--session", session, "--pin-tab", ...args], {
    input,
    env: { ...process.env, AGENT_BROWSER_ARGS: browserArgs },
    encoding: "utf8",
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0) throw Error(r.stderr || r.stdout || String(r.error));
  return r.stdout.trim();
}
/** @param {string} source @returns {unknown} */
function evaluate(source) {
  const r = z
    .looseObject({
      success: z.boolean(),
      error: z.string().nullable().optional(),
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
    .parse(JSON.parse(command(["--json", "eval", "--stdin"], source)));
  if (!r.success) throw Error(r.error ?? "agent-browser evaluation failed");
  if (!r.data) throw new Error("agent-browser evaluation omitted its data envelope");
  if (r.data.lifecycle?.relaunchedBrowser || r.data.lifecycle?.restartedBackground)
    console.log(JSON.stringify({ stage: "driver restart", lifecycle: r.data.lifecycle }));
  return r.data.result;
}
/** @param {number} ms */
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
/** @param {string} source @param {number} [timeout] */
async function until(source, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = evaluate(source);
    if (result) return result;
    await pause(250);
  }
  throw Error(`Timed out: ${source}`);
}
/** @param {string} name @param {unknown} ok @param {unknown} [detail] */
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) report.errors.push(name);
  console.log(JSON.stringify(report.checks.at(-1)));
  if (!ok) throw Error(name);
}
/** @param {number} i */
const state = (i) => stateSchema.parse(evaluate(`lifecycleProbe.state(${String(i)})`));
/** @param {number} i */
async function opened(i) {
  await until(
    `lifecycleProbe.instances[${String(i)}]?.g.cmd && lifecycleProbe.instances[${String(i)}].ready`,
  );
  await until(`lifecycleProbe.instances[${String(i)}].g.loadSettled`);
  await until(`lifecycleProbe.instances[${String(i)}].g.canvas.style.visibility === 'visible'`);
  check(`instance ${String(i)} owns live engine workers`, state(i).aliveWorkers > 0, state(i));
  const title = evaluate(`lifecycleProbe.instances[${String(i)}].g.evalChrome('document.title')`);
  check(`instance ${String(i)} renders fixture`, title === "Gecko picker probe", title);
}
function openSurf() {
  // Await startup within one driver request. Issuing another command while
  // Gecko allocates its worker pool can hit the driver's 3s browser-health
  // deadline and relaunch a healthy but busy browser onto about:blank.
  evaluate(
    `(async()=>{
      const index=lifecycleProbe.instances.length;
      await (await import('/sdk/system/apps.ts')).openApp('surf',{url:'file:///Home/Documents/gecko-probe.html'});
      const end=Date.now()+55000;
      while(Date.now()<end){
        const r=lifecycleProbe.instances[index];
        if(r?.ready && r.g.loadSettled) return true;
        if(r?.settled && !r.ready) return true;
        if(lifecycleProbe.holdWasm && lifecycleProbe.fetchHeld) return true;
        if(lifecycleProbe.holdProvider && lifecycleProbe.providerHeld) return true;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error('Engine did not settle during startup');
    })()`,
  );
}
async function closeAll() {
  evaluate("import('/sdk/system/apps.ts').then(m=>m.killApp('surf')); true");
  await until("document.querySelectorAll('.yore-window[app=surf]').length===0");
}
/** @param {number} i */
async function startAudio(i) {
  evaluate(
    `lifecycleProbe.instances[${String(i)}].g.evalChrome('(()=>{window.cleanupTicks=0;window.setInterval(()=>window.cleanupTicks++,25);globalThis.cleanupAudio=new AudioContext();const tone=cleanupAudio.createOscillator(),gain=cleanupAudio.createGain();gain.gain.value=0;tone.connect(gain).connect(cleanupAudio.destination);tone.start();document.addEventListener("pointerdown",()=>cleanupAudio.resume(),{once:true});cleanupAudio.resume();return "started"})()')`,
  );
  const box = geckoRectSchema.parse(
    evaluate(`lifecycleProbe.instances[${String(i)}].g.canvas.getBoundingClientRect().toJSON()`),
  );
  command(["mouse", "move", String(Math.round(box.x + 20)), String(Math.round(box.y + 20))]);
  command(["mouse", "down"]);
  command(["mouse", "up"]);
  await until(
    `lifecycleProbe.instances[${String(i)}].g.mod.geckoAudio?.ready && !!lifecycleProbe.instances[${String(i)}].g.mod.geckoAudio?.pending`,
  );
  evaluate(
    `lifecycleProbe.instances[${String(i)}].audio=lifecycleProbe.instances[${String(i)}].g.mod.geckoAudio.ctx; true`,
  );
  check(`instance ${String(i)} starts its audio bridge`, true);
}
/** @param {number} i */
async function cleaned(i) {
  await until(`lifecycleProbe.instances[${String(i)}].g.destroyed`);
  await pause(100);
  const errors = z.array(z.string()).parse(evaluate("lifecycleProbe.cleanupErrors"));
  check(`instance ${String(i)} teardown reports no errors`, errors.length === 0, errors);
  const result = state(i);
  check(
    `instance ${String(i)} releases workers and module`,
    result.aliveWorkers === 0 && !result.module && !result.startingModule,
    result,
  );
  if (evaluate(`!!lifecycleProbe.instances[${String(i)}].audio`)) {
    await until(`lifecycleProbe.instances[${String(i)}].audio.state === 'closed'`);
    check(`instance ${String(i)} closes its audio context`, true);
    // Do not make the observer retain a closed worklet/context during the heap check.
    evaluate(`lifecycleProbe.instances[${String(i)}].audio=null; true`);
  }
  check(
    `instance ${String(i)} releases sockets, script URL and queue`,
    result.sockets === 0 && !result.scriptUrl && result.queue === 0,
    result,
  );
  // Collection is an extra real-browser assertion, not a byte estimate from JS heap statistics.
  if (evaluate("typeof gc === 'function'")) {
    const ownerBefore = state(i);
    const startedAt = Date.now();
    const attempts = [];
    let collected = false;
    for (let attempt = 1; attempt <= 12; attempt++) {
      const gc = z
        .looseObject({ at: z.number(), durationMs: z.number() })
        .parse(
          evaluate(
            "(()=>{const start=performance.now();gc();return {at:performance.now(),durationMs:performance.now()-start}})()",
          ),
        );
      await pause(250);
      const observation = z
        .looseObject({ at: z.number(), collected: z.boolean() })
        .parse(
          evaluate(
            `({at:performance.now(),collected:lifecycleProbe.instances[${String(i)}].heap?.deref() === undefined})`,
          ),
        );
      collected = observation.collected;
      attempts.push({
        attempt,
        elapsedMs: Date.now() - startedAt,
        gcDurationMs: gc.durationMs,
        browserDelayMs: observation.at - gc.at,
        collected,
      });
      if (collected) break;
    }
    check(`instance ${String(i)} releases shared heap for collection`, collected, {
      attempts,
      elapsedMs: Date.now() - startedAt,
      ownerBefore,
      ownerAfter: state(i),
    });
  }
}
try {
  command([
    "--args",
    browserArgs,
    "open",
    `${base}/?user=LifecycleCheck&saver=0&welcome=0&mocknet=1`,
  ]);
  command(["set", "viewport", "1280", "900"]);
  await until(
    "!!navigator.serviceWorker.controller && !!document.querySelector('.yore-taskbar,#yore-taskbar')",
  );
  report.environment = evaluate(
    "import('/sdk/platform/renderer/dom/compositor.ts').then(c=>({composited:c.hostsEnabled(),ua:navigator.userAgent}))",
  );
  evaluate(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer, fixture, installOnly: true, isoUrl: process.env.GECKO_PROBE_ISO_URL })}))`,
  );
  stage("installed");
  const instrument = readFileSync(new URL("./gecko-lifecycle-setup.mjs", import.meta.url), "utf8");
  const instrumented = evaluate(instrument);
  console.log(JSON.stringify({ stage: "instrumented", result: instrumented }));
  stage("before open");
  openSurf();
  stage("after open");
  report.importEvents = evaluate("lifecycleProbe.importEvents");
  await opened(0);
  command(["screenshot", join(out, "open.png")]);
  command(["screenshot", ".yore-window[app=surf]", join(out, "open-window.png")]);
  const before = state(0);
  await closeAll();
  await pause(1000);
  if (mode === "baseline") {
    report.baseline = { before, after: state(0) };
  } else if (mode === "single") {
    await cleaned(0);
  } else {
    await cleaned(0);
    for (let i = 1; i <= 2; i++) {
      openSurf();
      await opened(i);
      await closeAll();
      await cleaned(i);
    }
    // Keep one engine live while another closes. Closing is through the real
    // window close button, so the app/renderer lifecycle owns the teardown.
    openSurf();
    await opened(3);
    await startAudio(3);
    openSurf();
    await opened(4);
    await startAudio(4);
    const position = geckoPointSchema.parse(
      evaluate(
        `(()=>{let n=lifecycleProbe.instances[4].g.canvas;while(n){const w=n.closest?.('.yore-window');if(w){const b=w.querySelector('[aria-label="Close"], .yore-close');if(!b)throw Error('No close button');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}}n=n.getRootNode()?.host}throw Error('No window')})()`,
      ),
    );
    command(["mouse", "move", String(Math.round(position.x)), String(Math.round(position.y))]);
    command(["mouse", "down"]);
    command(["mouse", "up"]);
    await cleaned(4);
    const survivor = evaluate("lifecycleProbe.instances[3].g.evalChrome('document.title')");
    check("closing one instance preserves the other", survivor === "Gecko picker probe", state(3));
    check(
      "closing one instance preserves the other audio context",
      evaluate("lifecycleProbe.instances[3].audio.state") === "running",
    );
    const ticks = Number(
      evaluate("lifecycleProbe.instances[3].g.evalChrome('window.cleanupTicks')"),
    );
    await until(
      `lifecycleProbe.instances[3].g.evalChrome('window.cleanupTicks').then(value=>Number(value)>${String(ticks)})`,
      10000,
    );
    check("closing one instance preserves the other guest timers", true);
    await closeAll();
    await cleaned(3);
    // Hold the engine fetch, so close must cancel a factory that has allocated
    // its pthread pool but has not produced a module/READY result.
    evaluate("lifecycleProbe.holdWasm=true; true");
    openSurf();
    await until("lifecycleProbe.instances[5] && lifecycleProbe.fetchHeld");
    const starting = state(5);
    await closeAll();
    await until("lifecycleProbe.instances[5].settled");
    check(
      "close during wasm fetch aborts initialization",
      evaluate("lifecycleProbe.fetchAborted"),
      starting,
    );
    await cleaned(5);
    evaluate("lifecycleProbe.holdWasm=false; true");
    openSurf();
    await opened(6);
    command(["screenshot", join(out, "reopened.png")]);
    // A real Gecko connection with a deliberately unresponsive test transport.
    // No successful response is fabricated; close must release this pending dial.
    evaluate(
      `(()=>{const r=lifecycleProbe.instances[6];r.pendingDone=false;r.g.load('http://pending.cleanup.test/').catch(()=>{}).finally(()=>r.pendingDone=true);return true})()`,
    );
    await until("lifecycleProbe.instances[6].sockets.some(s=>s.held&&!s.closed)");
    await closeAll();
    await until("lifecycleProbe.instances[6].pendingDone");
    await cleaned(6);
    openSurf();
    await opened(7);
    evaluate(
      `(()=>{const r=lifecycleProbe.instances[7];r.promptDone=false;r.g.evalChrome('prompt("Cleanup pending prompt", "")').catch(()=>{}).finally(()=>r.promptDone=true);return true})()`,
    );
    await until("!!document.querySelector('.yore-dialog')");
    await closeAll();
    await until("!document.querySelector('.yore-dialog')");
    await until("lifecycleProbe.instances[7].promptDone");
    check("closing engine withdraws its native prompt", true);
    await cleaned(7);
    openSurf();
    await opened(8);
    const guestRect = geckoRectSchema.parse(
      JSON.parse(
        z
          .string()
          .parse(
            evaluate(
              `lifecycleProbe.instances[8].g.evalChrome('JSON.stringify(document.querySelector("#single").getBoundingClientRect().toJSON())')`,
            ),
          ),
      ),
    );
    const hostRect = geckoRectSchema.parse(
      evaluate("lifecycleProbe.instances[8].g.canvas.getBoundingClientRect().toJSON()"),
    );
    command([
      "mouse",
      "move",
      String(Math.round(hostRect.x + guestRect.x + guestRect.width / 2)),
      String(Math.round(hostRect.y + guestRect.y + guestRect.height / 2)),
    ]);
    command(["mouse", "down"]);
    command(["mouse", "up"]);
    await until("!!document.querySelector('.yore-dialog')");
    await closeAll();
    await until("!document.querySelector('.yore-dialog')");
    check("closing engine withdraws its native file picker", true);
    await cleaned(8);
    evaluate("lifecycleProbe.badWasm=true; true");
    openSurf();
    await until("lifecycleProbe.instances[9]?.settled");
    check("failed engine initialization destroys its runtime", state(9).destroyed, state(9));
    await cleaned(9);
    await closeAll();
    evaluate("lifecycleProbe.badWasm=false; true");
    evaluate("lifecycleProbe.holdProvider=true; true");
    openSurf();
    await until("lifecycleProbe.providerHeld");
    await closeAll();
    await until("lifecycleProbe.instances[10].settled");
    check("closing engine cancels a pending filesystem provider", true);
    await cleaned(10);
    evaluate("lifecycleProbe.holdProvider=false; true");
    openSurf();
    await opened(11);
    command(["screenshot", join(out, "recovered.png")]);
    command(["screenshot", ".yore-window[app=surf]", join(out, "recovered-window.png")]);
    await closeAll();
    await cleaned(11);
    const cleanupErrors = z.array(z.string()).parse(evaluate("lifecycleProbe.cleanupErrors"));
    check("runtime cleanup reports no errors", cleanupErrors.length === 0, cleanupErrors);
  }
  command(["screenshot", join(out, "closed.png")]);
} catch (error) {
  report.errors.push(String(error instanceof Error && error.stack ? error.stack : error));
  try {
    stage("failure");
    writeFileSync(join(out, "console.txt"), command(["console"]));
    command(["screenshot", join(out, "failure.png")]);
  } catch {}
} finally {
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  if (!process.env.GECKO_PROBE_KEEP_BROWSER || !report.errors.length) {
    try {
      command(["close"]);
    } catch {}
  }
}
if (report.errors.length) {
  console.error(report.errors);
  process.exitCode = 1;
}
