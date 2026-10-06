#!/usr/bin/env node
// Exercise normal live upgrade and six complete desktop/Gecko reloads.
// Uses only the pinned agent-browser CLI; no debugger detach/reconnect recovery.
// BASE OLD_POINTER EXPECTED_LIVE_POINTER OUT
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";

const [base, oldPath, livePath, output] = process.argv.slice(2);
if (!base || !oldPath || !livePath || !output)
  throw Error("Expected BASE OLD_POINTER EXPECTED_LIVE_POINTER OUT");
const cli = resolve("node_modules/.bin/agent-browser");
const old = JSON.parse(readFileSync(oldPath, "utf8"));
const live = JSON.parse(readFileSync(livePath, "utf8"));
if (old.version === live.version) throw Error("The upgrade requires distinct engine versions");
const fixture = readFileSync(new URL("./fixtures/gecko-pickers.html", import.meta.url), "utf8");
const out = resolve(output);
mkdirSync(out, { recursive: true });
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "reload"], {
  encoding: "utf8",
});
if (scope.status !== 0) throw Error(scope.stderr);
const session = `${scope.stdout.trim()}-${process.pid}`;
const report = {
  driver: spawnSync(cli, ["--version"], { encoding: "utf8" }).stdout.trim(),
  image: live.image,
  rounds: [],
  errors: [],
};
function command(args, input) {
  const result = spawnSync(cli, ["--session", session, "--pin-tab", ...args], {
    input,
    encoding: "utf8",
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw Error(result.stderr || result.stdout || String(result.error));
  return result.stdout.trim();
}
function evaluate(source) {
  const result = JSON.parse(command(["--json", "eval", "--stdin"], source));
  if (!result.success) throw Error(result.error);
  return result.data.result;
}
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
function openSurf() {
  evaluate(`(()=>{
    import('/sdk/system/apps.ts').then(a=>a.openApp('surf',{url:'file:///Home/Documents/gecko-probe.html'}));
    return true;
  })()`);
}
function nextButton() {
  return /button "Installer next" \[ref=(e\d+)\]/.exec(command(["snapshot", "-i"]))?.[1];
}
// Observation only: no engine, network, or fetch behavior is replaced.
const initPath = join(out, "startup-init.js");
writeFileSync(
  initPath,
  `(()=>{
    localStorage['yore.canvas.clockDebug']='1';
    let beats=0,last=performance.now(),worst=0;
    setInterval(()=>{const now=performance.now();worst=Math.max(worst,now-last);last=now;beats++},250);
    const workers=[];const NativeWorker=globalThis.Worker;
    globalThis.Worker=class extends NativeWorker{
      constructor(url,options){super(url,options);workers.push({at:performance.now(),url:String(url)});}
    };
    performance.setResourceTimingBufferSize(5000);
    globalThis.geckoReloadProbe={dump:()=>({beats,worst,workers,
      controller:navigator.serviceWorker.controller?.scriptURL,
      resources:performance.getEntriesByType('resource').map(r=>({url:r.name,start:r.startTime,duration:r.duration})),
      frame:globalThis.yoreFrameClock?.dump()})};
  })();`,
);
try {
  command([
    "--init-script",
    initPath,
    "open",
    `${base}/?user=ReloadCheck&saver=0&welcome=0&mocknet=1`,
  ]);
  await desktop();
  evaluate(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer: old, fixture, installOnly: true })}))`,
  );
  command(["reload"]);
  await desktop();
  openSurf();
  command(["click", `@${await until(nextButton)}`]);
  command(["click", `@${await until(nextButton)}`]);
  for (let round = 0; round <= 6; round++) {
    if (round) {
      command(["reload"]);
      await desktop();
      openSurf();
    }
    await until(() =>
      evaluate(
        "document.querySelector('.yore-window[app=surf]')?.textContent.includes('Gecko picker probe')",
      ),
    );
    const diagnostics = evaluate("geckoReloadProbe.dump()");
    writeFileSync(join(out, `round-${round}.json`), JSON.stringify(diagnostics, null, 2) + "\n");
    command(["screenshot", join(out, `round-${round}.png`)]);
    const result = {
      round,
      ok: true,
      worstHeartbeatMs: diagnostics.worst,
      workers: diagnostics.workers.length,
    };
    report.rounds.push(result);
    console.log(JSON.stringify(result));
  }
  const installed = evaluate(`(async()=>{
    const files=await import('/sdk/system/files.ts');
    const path='/Home/Library/Discs/gecko.iso';
    const entry=await files.stat(path);const blob=await files.readBlob(path);
    const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    return {version:entry.pkgVersion,bytes:blob.size,
      sha256:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join(''),
      fetchNative:Function.prototype.toString.call(fetch).includes('[native code]')};
  })()`);
  report.installed = installed;
  if (
    installed.version !== live.version ||
    installed.sha256 !== live.image.sha256 ||
    installed.bytes !== live.image.bytes ||
    !installed.fetchNative
  )
    throw Error("Normal installer did not retain the exact expected live image");
} catch (error) {
  report.errors.push(String(error));
  try {
    writeFileSync(
      join(out, "stall.json"),
      JSON.stringify(evaluate("geckoReloadProbe.dump()"), null, 2),
    );
    command(["screenshot", join(out, "stall.png")]);
  } catch {}
} finally {
  try {
    writeFileSync(join(out, "console.txt"), command(["console"]));
  } catch {}
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  try {
    command(["close"]);
  } catch {}
}
console.log(JSON.stringify({ rounds: report.rounds.length, errors: report.errors }));
if (report.errors.length) process.exitCode = 1;
