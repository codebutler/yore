#!/usr/bin/env node
// Counts #2203's signature on YouTube in Surf's Gecko, one fresh profile per
// run, driven only through agent-browser: install the shipped disc, then
// home → watch (a fixed video: the logged-out home feed is empty) → home.
//
// Usage: node scripts/e2e/surf-gecko-youtube-count.mjs BASE OUT_DIR ARM RUNS
//   ARM: jit | nojit | jit-validate (JIT on with GECKO_WJ_VALIDATEHELPER=1)
// GECKO_COUNT_FULL_THREADS=1 sets yore.gecko.threadFullDebug, so a thread
// death captures its whole stack (slower; leave it off for rate counts).
//
// Each run is classified from the engine's own log (sessionDebug prints,
// threadDebug, socketDebug), collected in the page from before Surf opens:
//   signature  the watch app threw `insertBefore … not implement interface
//              Node` or `this.primary is null` (#2203)
//   stall      the watch title never came while the engine kept answering
//   death      a Gecko thread died
//   ok         every title came and none of the above happened
//   invalid    the run proves nothing: no engine log, the disc did not
//              install, a JIT arm shows no JIT compile line, or the page
//              aborted the watch navigation itself (`superseded`)
// Socket failures and error closes are kept with their time relative to the
// watch navigation, so a hit can be checked for a dropped connection before
// the first TypeError. The guest is TLS, so they name hosts, not URLs. Not
// measured: the old counter's `player_es6` chunk count. The engine logs a
// guest URL only when its load fails or stops, so no successful load shows.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { unwrapAgentBrowserResponse } from "./lib/agent-browser-response.ts";
import { hostAction } from "./gecko-probe-actions.mjs";

const [baseArg, outputPath, armArg, runsText] = process.argv.slice(2);
const runs = Number(runsText);
if (
  !baseArg ||
  !outputPath ||
  !armArg ||
  !["jit", "nojit", "jit-validate"].includes(armArg) ||
  !Number.isInteger(runs) ||
  runs < 1
)
  throw new Error("Usage: surf-gecko-youtube-count.mjs BASE OUT_DIR jit|nojit|jit-validate RUNS");
const base = baseArg;
const arm = armArg;
const jit = arm !== "nojit";
const out = resolve(outputPath, arm);
mkdirSync(out, { recursive: true });
const cli = resolve("node_modules/.bin/agent-browser");
const HOME = "https://www.youtube.com/";
const WATCH = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const WATCH_TITLE = /me at the zoo - youtube/i;
const HOME_TITLE = /^youtube$/i;
const SIGNATURE = /insertBefore[^\n]*does not implement interface Node|this\.primary is null/;
const TITLE_TIMEOUT_MS = 180_000;
/** The TypeError lands 1–5 s after the watch page loads. */
const WATCH_DWELL_MS = 15_000;
/** YouTube's home page reloads itself with `?themeRefresh=1` a few seconds
 *  after its title, which aborts a navigation started before it. */
const HOME_SETTLE_MS = 15_000;
/** The home page's own refresh, after the watch navigation began: it cancels
 *  that navigation. (The watch page refreshes itself too, which is harmless.) */
const SUPERSEDED = /\[gecko-session\] location https:\/\/www\.youtube\.com\/\?themeRefresh=1/;

const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "yt2203"], {
  encoding: "utf8",
});
if (scope.status !== 0) throw new Error(scope.stderr || "Could not determine session scope");
const scopeId = scope.stdout.trim();

const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

/** The collector, installed after boot and before Surf opens. It keeps every
 *  console line but the location/title poll's eval traces, which it counts
 *  (their last time is the engine's last answer). */
const COLLECTOR = `(() => {
  if (globalThis.__yt2203) return true;
  const state = { t0: performance.now(), lines: [], evalDone: 0, lastEvalDone: 0 };
  globalThis.__yt2203 = state;
  const noise = /^\\[gecko(?:-session)?\\] (?:cmd \\d+ eval|done \\d+)/;
  for (const level of ["log", "debug", "info", "warn", "error"]) {
    const native = console[level].bind(console);
    console[level] = (...args) => {
      const text = args.map((a) => typeof a === "string" ? a : a instanceof Error ? String(a) : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()).join(" ");
      const t = Math.round(performance.now() - state.t0);
      if (noise.test(text)) {
        if (/ done /.test(text)) { state.evalDone++; state.lastEvalDone = t; }
      } else state.lines.push({ t, level, text: text.slice(0, text.startsWith("[gecko-thread]") ? 65536 : 4000) });
      native(...args);
    };
  }
  return true;
})()`;

/** @param {string} session */
function client(session) {
  /** @param {string[]} args @param {string} [input] */
  const command = (args, input) => {
    const result = spawnSync(cli, ["--session", session, "--pin-tab", ...args], {
      input,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0)
      throw new Error(
        `${String(args[0])}: ${result.stderr || result.stdout || String(result.error)}`,
      );
    return result.stdout.trim();
  };
  /** @param {string} source @returns {unknown} */
  const evaluate = (source) =>
    unwrapAgentBrowserResponse(command(["--json", "eval", "--stdin"], source));
  return { command, evaluate };
}

/** @template T @param {() => T} probe @param {number} timeout @param {string} what */
async function until(probe, timeout, what) {
  const end = Date.now() + timeout;
  for (;;) {
    let value;
    try {
      value = probe();
    } catch {
      value = null;
    }
    if (value) return value;
    if (Date.now() >= end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(1000);
  }
}

/** @param {number} index */
async function trial(index) {
  const session = `${scopeId}-${arm}-${String(index)}-${String(process.pid)}`;
  const { command, evaluate } = client(session);
  const started = Date.now();
  /** @type {Record<string, unknown> & {errors: string[], phases: Record<string, number>}} */
  const run = { index, arm, session, errors: [], phases: {} };
  const mark = (/** @type {string} */ phase) => {
    run.phases[phase] = Date.now() - started;
  };
  const surfTitle = () =>
    z
      .string()
      .parse(
        evaluate(
          "document.querySelector('.yore-window[app=surf]')?.innerText.split('\\n')[0].trim() ?? ''",
        ),
      );
  /** @param {string} url */
  const surfOpen = (url) =>
    evaluate(
      `import('/sdk/system/scripting/clients.ts').then(c=>c.Surf.open({url:${JSON.stringify(url)}})).then(()=>true)`,
    );
  try {
    command(["--args", "--mute-audio", "open", `${base}/?user=YTCount&saver=0&welcome=0`]);
    command(["set", "viewport", "1280", "900"]);
    await until(
      () =>
        evaluate(
          "!!navigator.serviceWorker?.controller && !!document.querySelector('#yore-taskbar')",
        ),
      90_000,
      "the desktop",
    );
    mark("desktop");
    const engineEnv = { GECKO_WJ_COMPILESTAT: "1" };
    if (arm === "jit-validate") Object.assign(engineEnv, { GECKO_WJ_VALIDATEHELPER: "1" });
    evaluate(`(() => {
      ${jit ? "localStorage['yore.gecko.wasmJit']='1';" : "localStorage.removeItem('yore.gecko.wasmJit');"}
      localStorage['yore.gecko.sessionDebug']='1';
      localStorage['yore.gecko.threadDebug']='1';
      ${process.env.GECKO_COUNT_FULL_THREADS === "1" ? "localStorage['yore.gecko.threadFullDebug']='1';" : ""}
      localStorage['yore.gecko.socketDebug']='1';
      localStorage['yore.gecko.engineEnv']=${JSON.stringify(JSON.stringify(engineEnv))};
      return true;
    })()`);
    evaluate(COLLECTOR);
    evaluate(
      `import('/sdk/system/apps.ts').then(a=>a.openApp('surf',{url:${JSON.stringify(HOME)}})).then(()=>true)`,
    );
    // Click through Setup: Next starts the download, Finish closes it.
    const installEnd = Date.now() + 300_000;
    let sawInstaller = false;
    for (;;) {
      const snap = command(["snapshot", "-i"]);
      const next = /button "Installer next"( \[disabled)?[^\]]*ref=(e\d+)\]/.exec(snap);
      if (!next) {
        if (sawInstaller || Date.now() > started + 60_000) break;
      } else {
        sawInstaller = true;
        // A page still in its transition is "covered"; hostAction waits it out.
        if (!next[1] && next[2])
          try {
            hostAction(command, ["click", `@${next[2]}`], run);
          } catch {}
      }
      if (Date.now() > installEnd) throw new Error("Timed out in Setup");
      await sleep(2000);
    }
    run.installed = z
      .string()
      .nullable()
      .parse(
        evaluate(
          "import('/sdk/system/files.ts').then(f=>f.stat('/Home/Library/packages/Discs/gecko.iso')).then(e=>e?String(e.pkgVersion):null)",
        ),
      );
    if (!run.installed) throw new Error("Gecko did not install");
    mark("installed");
    await until(() => HOME_TITLE.test(surfTitle()), TITLE_TIMEOUT_MS, "the home title");
    mark("home");
    await sleep(HOME_SETTLE_MS);
    const watchAt = z.number().parse(evaluate("Math.round(performance.now()-__yt2203.t0)"));
    run.watchAt = watchAt;
    surfOpen(WATCH);
    try {
      await until(() => WATCH_TITLE.test(surfTitle()), TITLE_TIMEOUT_MS, "the watch title");
      mark("watch");
      run.watchTitle = true;
    } catch {
      run.watchTitle = false;
    }
    await sleep(WATCH_DWELL_MS);
    command(["screenshot", join(out, `run-${String(index)}-watch.png`)]);
    if (run.watchTitle) {
      surfOpen(HOME);
      try {
        await until(() => HOME_TITLE.test(surfTitle()), TITLE_TIMEOUT_MS, "the home title again");
        mark("home-again");
        run.homeAgain = true;
      } catch {
        run.homeAgain = false;
      }
    }
  } catch (error) {
    run.errors.push(String(error));
  }
  try {
    const state = z
      .object({
        lines: z.array(z.object({ t: z.number(), level: z.string(), text: z.string() })),
        evalDone: z.number(),
        lastEvalDone: z.number(),
        now: z.number(),
      })
      .parse(evaluate("({...__yt2203, now: Math.round(performance.now()-__yt2203.t0)})"));
    writeFileSync(
      join(out, `run-${String(index)}-log.txt`),
      state.lines.map((l) => `${String(l.t)} ${l.level} ${l.text}`).join("\n") + "\n",
    );
    const watchAt = typeof run.watchAt === "number" ? run.watchAt : Infinity;
    const hits = state.lines.filter((l) => SIGNATURE.test(l.text));
    const firstHit = hits[0]?.t ?? Infinity;
    const engineLines = state.lines.filter((l) => l.text.startsWith("[gecko"));
    const socketTrouble = state.lines
      .filter((l) => /^\[gecko-sock\] (?:fail|close \d+ \S+ error)/.test(l.text))
      .map((l) => ({ t: l.t, sinceWatch: l.t - watchAt, text: l.text.slice(0, 300) }));
    Object.assign(run, {
      engineLines: engineLines.length,
      evalAnswers: state.evalDone,
      lastEvalAnswerAgoMs: state.now - state.lastEvalDone,
      jitCompileLines: state.lines.filter((l) => /wj-compilestat|\[wj-/.test(l.text)).length,
      deaths: state.lines
        .filter((l) => /\[gecko-thread\] (?:DEATH|pthread error)/.test(l.text))
        .map((l) => l.text.slice(0, 300)),
      superseded: state.lines.some((l) => l.t >= watchAt && SUPERSEDED.test(l.text)),
      signature: hits.map((l) => ({
        t: l.t,
        sinceWatch: l.t - watchAt,
        text: l.text.slice(0, 300),
      })),
      pageErrors: state.lines.filter((l) => /JavaScript error: https?:/.test(l.text)).length,
      socketTrouble,
      socketTroubleBeforeSignature: socketTrouble.filter((s) => s.t < firstHit && s.t >= watchAt),
      sockets: state.lines.filter((l) => l.text.startsWith("[gecko-sock] open")).length,
    });
  } catch (error) {
    run.errors.push(`collect: ${String(error)}`);
  }
  try {
    writeFileSync(join(out, `run-${String(index)}-console.txt`), command(["console"]));
  } catch {}
  try {
    command(["close"]);
  } catch {}
  run.seconds = Math.round((Date.now() - started) / 1000);
  run.outcome = classify(run);
  writeFileSync(join(out, `run-${String(index)}.json`), JSON.stringify(run, null, 2) + "\n");
  return run;
}

/** @param {Record<string, unknown>} run */
function classify(run) {
  const count = (/** @type {unknown} */ v) => (Array.isArray(v) ? v.length : 0);
  if (!run.installed || typeof run.engineLines !== "number" || run.engineLines === 0)
    return "invalid";
  if (jit && run.jitCompileLines === 0) return "invalid";
  if (count(run.signature)) return "signature";
  if (count(run.deaths)) return "death";
  if (run.watchTitle === false) return run.superseded ? "invalid" : "stall";
  if (run.watchTitle !== true || count(run.errors)) return "invalid";
  return "ok";
}

/** @type {Record<string, unknown>[]} */
const results = [];
for (let index = 1; index <= runs; index++) {
  const run = await trial(index);
  results.push(run);
  console.log(
    JSON.stringify({
      index,
      outcome: run.outcome,
      seconds: run.seconds,
      phases: run.phases,
      errors: run.errors,
    }),
  );
}
/** @type {Record<string, number>} */
const outcomes = {};
for (const run of results) outcomes[String(run.outcome)] = (outcomes[String(run.outcome)] ?? 0) + 1;
const summary = {
  arm,
  fullThreadDebug: process.env.GECKO_COUNT_FULL_THREADS === "1",
  runs,
  outcomes,
  installed: [...new Set(results.map((r) => r.installed))],
  driver: spawnSync(cli, ["--version"], { encoding: "utf8" }).stdout.trim(),
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary));
