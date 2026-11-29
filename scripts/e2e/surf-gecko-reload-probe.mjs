#!/usr/bin/env node
// Exercise normal live upgrade and six complete desktop/Gecko reloads.
// Uses only the pinned agent-browser CLI; no debugger detach/reconnect recovery.
// Page-initiated reloads avoid the CLI's stale pre-isolation document (#1458).
// BASE OLD_POINTER|fresh EXPECTED_LIVE_POINTER OUT
// GECKO_PROBE_CANDIDATE_CHANNEL=1 substitutes only the candidate channel manifest.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { z } from "zod";
import { geckoPointerSchema } from "./lib/gecko-report-schemas.mjs";
import { unwrapAgentBrowserResponse } from "./lib/agent-browser-response.ts";
import { hostAction } from "./gecko-probe-actions.mjs";

const [base, oldPath, livePath, output] = process.argv.slice(2);
if (!base || !oldPath || !livePath || !output)
  throw Error("Expected BASE OLD_POINTER|fresh EXPECTED_LIVE_POINTER OUT");
const cli = resolve("node_modules/.bin/agent-browser");
const old =
  oldPath === "fresh" ? null : geckoPointerSchema.parse(JSON.parse(readFileSync(oldPath, "utf8")));
const live = geckoPointerSchema.parse(JSON.parse(readFileSync(livePath, "utf8")));
if (old?.version === live.version) throw Error("The upgrade requires distinct engine versions");
const candidateChannel = process.env.GECKO_PROBE_CANDIDATE_CHANNEL === "1";
const startupDiagnostics = process.env.GECKO_PROBE_STARTUP_DIAGNOSTICS !== "0";
const fixture = readFileSync(new URL("./fixtures/gecko-pickers.html", import.meta.url), "utf8");
const out = resolve(output);
mkdirSync(out, { recursive: true });
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "reload"], {
  encoding: "utf8",
});
if (scope.status !== 0) throw Error(scope.stderr);
const session = `${scope.stdout.trim()}-${String(process.pid)}`;
/** @type {Record<string,unknown>&{reloads:unknown[],rounds:unknown[],errors:string[]}} */
const report = {
  session,
  mode: old ? "upgrade" : "fresh",
  candidateChannel,
  startupDiagnostics,
  reloadMethod: "location.reload",
  reloads: [],
  driver: spawnSync(cli, ["--version"], { encoding: "utf8" }).stdout.trim(),
  image: live.image,
  rounds: [],
  errors: [],
};
/** @param {string[]} args @param {string} [input] */
function command(args, input) {
  const result = spawnSync(
    cli,
    ["--session", session, "--pin-tab", "--hide-scrollbars", "false", ...args],
    {
      input,
      encoding: "utf8",
      timeout: 60000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.status !== 0) throw Error(result.stderr || result.stdout || String(result.error));
  return result.stdout.trim();
}
/** @param {string} source @returns {unknown} */
function evaluate(source) {
  return unwrapAgentBrowserResponse(command(["--json", "eval", "--stdin"], source));
}
/** @template T @param {()=>T} fn @param {number} [timeout] @returns {Promise<NonNullable<T>>} */
async function until(fn, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = fn();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 500));
  }
  throw Error("Timed out waiting for desktop, installer, or Gecko page");
}
async function desktop() {
  await until(() =>
    evaluate(
      "!!navigator.serviceWorker.controller && !!document.querySelector('.yore-taskbar,#yore-taskbar')",
    ),
  );
}
async function reloadDesktop() {
  const before = z.number().parse(evaluate("performance.timeOrigin"));
  // Reproduced with no Gecko installed: CLI Page.reload returned the older,
  // non-isolated bootstrap document. In the same session location.reload()
  // advanced timeOrigin and booted normally. Require that new document here.
  evaluate("setTimeout(()=>location.reload(),100);true");
  await until(() => z.number().parse(evaluate("performance.timeOrigin")) > before);
  await desktop();
  const after = z
    .looseObject({ origin: z.number(), isolated: z.boolean() })
    .parse(evaluate("({origin:performance.timeOrigin,isolated:crossOriginIsolated})"));
  report.reloads.push({ before, ...after });
  if (!after.isolated) throw Error("Reloaded desktop is not cross-origin isolated");
}
function openSurf() {
  // Apply candidate selection only after the real desktop has booted. Keeping
  // it out of an init script also lets the production startup control run
  // without injected startup code. ISO requests keep using the original fetch.
  // Driver `network route --body` lacks the CORS headers for this cross-origin
  // manifest, so use the same narrow override as the other candidate probes.
  if (candidateChannel)
    evaluate(
      `(()=>{const nativeFetch=globalThis.fetch.bind(globalThis);globalThis.fetch=(input,init)=>String(input?.url||input)==='https://pc-previews.eric-c6b.workers.dev/packages/gecko/latest.json'?Promise.resolve(new Response(${JSON.stringify(JSON.stringify(live))},{headers:{'Content-Type':'application/json'}})):nativeFetch(input,init);return true})()`,
    );
  evaluate(`(()=>{
    import('/sdk/system/apps.ts').then(a=>a.openApp('surf',{url:'file:///Home/Documents/gecko-probe.html'}));
    return true;
  })()`);
}
function nextButton() {
  return /button "Installer next" \[ref=(e\d+)\]/.exec(command(["snapshot", "-i"]))?.[1];
}
const diagnostics = () =>
  z
    .looseObject({ worst: z.number().nullable(), workers: z.array(z.unknown()) })
    .parse(
      evaluate(
        "globalThis.geckoReloadProbe?.dump() || ({url:location.href,ready:document.readyState,workers:[],worst:null})",
      ),
    );
// Optional startup observation; disabled controls inject no startup script.
const initPath = join(out, "startup-init.js");
writeFileSync(
  initPath,
  `(()=>{
    if (!${String(startupDiagnostics)}) return;
    localStorage['yore.canvas.clockDebug']='1';
    let beats=0,last=performance.now(),worst=0;
    setInterval(()=>{const now=performance.now();worst=Math.max(worst,now-last);last=now;beats++},250);
    const workers=[];const NativeWorker=globalThis.Worker;
    globalThis.Worker=class extends NativeWorker{
      constructor(url,options){super(url,options);workers.push({at:performance.now(),url:String(url)});}
    };
    performance.setResourceTimingBufferSize(5000);
    globalThis.geckoReloadProbe={dump:()=>({beats,worst,workers,
      url:location.href,ready:document.readyState,title:document.title,
      scripts:[...document.scripts].map(s=>({src:s.src,type:s.type})),
      controller:navigator.serviceWorker.controller?.scriptURL,
      resources:performance.getEntriesByType('resource').map(r=>({url:r.name,start:r.startTime,duration:r.duration})),
      frame:globalThis.yoreFrameClock?.dump()})};
  })();`,
);
try {
  report.phase = "initial desktop";
  command([
    ...(startupDiagnostics ? ["--init-script", initPath] : []),
    "open",
    `${base}/?user=ReloadCheck&saver=0&welcome=0&mocknet=1`,
  ]);
  command(["set", "viewport", "1280", "900"]);
  await desktop();
  if (old) {
    report.phase = "seed old disc";
    evaluate(
      `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer: old, fixture, installOnly: true })}))`,
    );
    report.phase = "reload after seeding old disc";
    await reloadDesktop();
  } else {
    const existing = evaluate(
      "import('/sdk/system/files.ts').then(f=>f.stat('/Home/Library/packages/Discs/gecko.iso')).then(e=>e?.pkgVersion || null)",
    );
    if (existing) throw Error("Fresh installation profile already has Gecko");
    evaluate(
      `import('/sdk/system/files.ts').then(f=>f.writeText('/Home/Documents/gecko-probe.html',${JSON.stringify(fixture)}))`,
    );
  }
  report.phase = "open installer";
  openSurf();
  hostAction(command, ["click", `@${await until(nextButton)}`], report);
  hostAction(command, ["click", `@${await until(nextButton)}`], report);
  for (let round = 0; round <= (old ? 6 : 0); round++) {
    report.phase = `engine round ${String(round)}`;
    if (round) {
      report.phase = `desktop reload ${String(round)}`;
      await reloadDesktop();
      report.phase = `engine round ${String(round)}`;
      openSurf();
    }
    await until(() =>
      evaluate(
        "document.querySelector('.yore-window[app=surf]')?.textContent.includes('Gecko picker probe')",
      ),
    );
    const sample = diagnostics();
    writeFileSync(join(out, `round-${String(round)}.json`), JSON.stringify(sample, null, 2) + "\n");
    command(["screenshot", join(out, `round-${String(round)}.png`)]);
    const result = {
      round,
      ok: true,
      worstHeartbeatMs: sample.worst,
      workers: sample.workers.length,
    };
    report.rounds.push(result);
    console.log(JSON.stringify(result));
  }
  const installed = z
    .looseObject({
      version: z.union([z.string(), z.number()]),
      bytes: z.number(),
      sha256: z.string(),
      fetchNative: z.boolean(),
    })
    .parse(
      evaluate(`(async()=>{
    const files=await import('/sdk/system/files.ts');
    const path='/Home/Library/packages/Discs/gecko.iso';
    const entry=await files.stat(path);const blob=await files.readBlob(path);
    const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    return {version:entry.pkgVersion,bytes:blob.size,
      sha256:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join(''),
      fetchNative:Function.prototype.toString.call(fetch).includes('[native code]')};
  })()`),
    );
  report.installed = installed;
  if (
    installed.version !== live.version ||
    installed.sha256 !== live.image.sha256 ||
    installed.bytes !== live.image.bytes ||
    installed.fetchNative !== !candidateChannel
  )
    throw Error("Normal installer did not retain the exact expected live image");
  report.phase = "complete";
} catch (error) {
  report.errors.push(String(error));
  try {
    writeFileSync(join(out, "stall.json"), JSON.stringify(diagnostics(), null, 2));
    command(["screenshot", join(out, "stall.png")]);
  } catch {}
} finally {
  try {
    writeFileSync(join(out, "console.txt"), command(["console"]));
  } catch {}
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  if (process.env.GECKO_PROBE_KEEP_OPEN !== "1") {
    try {
      command(["close"]);
    } catch {}
  }
}
console.log(JSON.stringify({ rounds: report.rounds.length, errors: report.errors }));
if (report.errors.length) process.exitCode = 1;
