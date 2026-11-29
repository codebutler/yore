import { valueText } from "../../sdk/std/value-text.ts";
// Browser baseline for the Skia output-damage work (docs/perf/2026-11-skia-output-damage.md).
//
// Drives an already-running agent-browser session over raw CDP (its mouse
// cannot drag on the Skia canvas): boots the desktop with ?renderer=skia, opens
// the standard app set, then records `yoreSkiaPerformance` frames for three
// loads (hover across the Filer tree, idle, drag a window) and prints p50/p95
// of the frame interval and of the compose/present/total CPU time.
//
//   bunx agent-browser --session S --args "--no-sandbox" open about:blank
//   bunx agent-browser --session S set viewport 1440 900
//   bun scripts/perf/skia-output-damage-baseline.mjs --cdp "$(bunx agent-browser --session S get cdp-url)" \
//     --url "http://127.0.0.1:5391/?user=Eric&saver=0&welcome=0&renderer=skia" --label gpu --out run.json
//
// --paint-trace turns on `yore.skia.paintTraceDebug` before the page loads
// and adds each load's `yoreSkiaPaint.dump()` (per-root paint outcomes with
// their reasons, frame causes with their callers) and its last frames.
//
// --damage-verify turns on `yore.skia.damageVerify` before the page loads and
// tallies each load's `[skia-damage]` checks (cached paths compared with a
// full paint): how many ran, how many differed, and the first differing lines.
// Each check paints the root twice more, so read timings from runs without it.
// It also turns on `yore.skia.outputDamageVerify` (the output-damage pixel
// oracle: each clipped frame compared with a full compose) and counts its
// `[skia-output-damage] mismatch` lines, with each load's frames as
// `yoreOutputDamage.frames()` saw them (full / partial / empty, verified,
// damaged fraction of the surface): `outputDamage`.
//
// --gpu turns on `yore.skia.gpuTimerDebug` before the page loads: each
// profiled frame's GL work, acquire to the surface flush, is wrapped in a
// WebGL2 TIME_ELAPSED query (EXT_disjoint_timer_query_webgl2, exposed on the
// cross-origin-isolated page; gpu-frame-timer.ts). Each load then reports the
// GPU time per frame (`gpu`, p50/p95 ms), the summed GPU time per second of
// the load's frame span (`gpuMsPerSecond`), how many frames got one
// (`gpuTimedFrames`) and how many did not (`gpuUntimedFrames`: a frame with
// nothing to present ends its query unkept). It
// covers the page's CanvasKit context only: not the 2D copy into the visible
// canvas, not Chrome's compositor. The script fails if the page has no timer.
//
// --present-verify checks the browser's partial present itself (the oracle
// above checks only the backing): after the loads the pointer sweeps the
// Filer tree with partial frames and comes to rest on a row (so the last
// partial frame drew its hover), and the visible canvas is read. A 6x6 mark is
// painted on it, the kill switch goes on (`yore.skia.outputDamage=0`: every
// frame full) and the pointer goes to another row and back, so the same state
// is drawn in full; it is read again. Reports how
// many pixels differ (`presentVerify`: count, bounding box, max delta) and
// whether the mark went (`markGone`: false means no full frame was drawn, so
// the check proves nothing). Run it on a still desktop (--skip
// mail,clock,text: the Mail dot, the clock hand and a caret change pixels
// between the two reads on their own).
//
// --fractional sends the hover and drag sweeps' pointer positions unrounded
// (CDP takes fractional CSS pixels), so a dragged window moves by fractions
// of a device pixel. --no-snap turns the desktop's grid snap off
// (`yore.desktop.snap`), so the drag follows the pointer with no elastic
// offset. With --paint-trace, each load also reports `moving`: per window
// root whose position changed, the outcome of every traced frame with its
// position, device-pixel phase and changed inputs, and a tally.
//
// --local key=value[,key=value…] (repeatable) sets localStorage keys before the page loads.
// --dump name adds the page global `name` (JSON) to each load, reset at the
// load's start when it has a reset(). --raf-tally wraps requestAnimationFrame
// before the page loads and reports, per load, its callers by stack with the
// gaps between their requests (`rafTally`): what drives the page's frames.
//
// --loads hover,idle,drag picks which loads run (default all three; the
// opaque-region loads are occlude and covered (Task 12, below); the
// window-effect loads are cube (the desktop cube), minimize (genie), maximize (morph), sheet, wobble
// (a drag with wobbly windows on) and close (fade); the non-window-root loads
// are taskbar (a hover sweep along the taskbar and tray), start (the Start
// menu opened, hovered, closed), popover (a context menu opened, hovered,
// closed) and theme (dark/light and the accent switched));
// --load-ms sets each load's length (--idle-ms the idle load's alone). With --paint-trace every traced frame
// of the load is collected (the in-page ring keeps only the last 240), and
// the load reports `frameCauses`: per frame, the kinds of cause that asked
// for it, tallied (`causeKinds`, each frame counted once per kind), with the
// frames per 5 s each kind accounts for (`causeKindsPer5s`).
//
// Every load also counts the bus events that pulse a tray icon (YoreNet's
// `yore.network.activity`, Sharing's `yore.sharing.request`) with their
// times and the YoreNet state at the load's start and end (`trayFlashes`),
// and splits the drawn frames into `flash` (inside the 300 ms after a flash:
// the tray's 220 ms brightness pulse plus slack) and `other`. This needs no
// paint trace, so it works on trees that predate it. --flash-ms N emits
// `yore.network.activity` every N ms during the idle load (a stimulus: what
// one YoreNet traffic flash costs, without waiting for real traffic).
//
// Readiness, not timers: after navigating the script waits for the desktop
// (the Skia profiler installed, the taskbar laid out, fonts loaded), and after
// each app opens for its window to be laid out. Wrench opens on a project
// file the script writes (the New tab's default, a blank project), so no
// New-or-Open dialog is raised and nothing is clicked.
import { z } from "zod";
const recordValue = z.record(z.string(), z.unknown());
const frameSchema = z.looseObject({
  start: z.number(),
  interval: z.number().nullish(),
  duration: z.number().nullish(),
  outcome: z.string(),
  compose: z.number().nullish(),
  present: z.number().nullish(),
  acquire: z.number().nullish(),
  patch: z.number().nullish(),
  observe: z.number().nullish(),
  submit: z.number().nullish(),
  post: z.number().nullish(),
  scheduleDelay: z.number().nullish(),
  damage: z.looseObject({ bufferAge: z.number(), fraction: z.number() }).nullish(),
});
const traceSchema = z.looseObject({
  summary: z.unknown(),
  frameCauses: z.looseObject({ frames: z.number(), causeKinds: z.record(z.string(), z.number()) }),
  moving: z.record(z.string(), z.looseObject({ tally: z.unknown() })).optional(),
});
const gpuSchema = z.looseObject({
  times: z.array(z.looseObject({ start: z.number(), gpuMs: z.number().nullish() })),
  timer: recordValue.nullable(),
});
/** @param {unknown} text @returns {unknown} */
const parseJson = (text) => JSON.parse(z.string().parse(text));
/** @param {string} name @param {string} [fallback] */
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : process.argv[i + 1];
};
/** Every value of a repeatable option (`--local a=1 --local b=2`).
 * @param {string} name */
const args = (name) =>
  process.argv.flatMap((value, i) =>
    value === name && i + 1 < process.argv.length ? [process.argv[i + 1]] : [],
  );
const cdp = arg("--cdp"),
  url = arg("--url"),
  label = arg("--label", "run"),
  out = arg("--out"),
  loadMs = Number(arg("--load-ms", "5000")),
  idleMs = Number(arg("--idle-ms", String(loadMs))),
  flashMs = Number(arg("--flash-ms", "0")),
  paintTrace = process.argv.includes("--paint-trace"),
  damageVerify = process.argv.includes("--damage-verify"),
  gpu = process.argv.includes("--gpu"),
  presentVerify = process.argv.includes("--present-verify"),
  fractional = process.argv.includes("--fractional"),
  noSnap = process.argv.includes("--no-snap"),
  dumpGlobal = arg("--dump"),
  rafTally = process.argv.includes("--raf-tally"),
  loads = new Set((arg("--loads", "hover,idle,drag") ?? "hover,idle,drag").split(","));
if (!cdp || !url)
  throw new Error("usage: --cdp <ws url> --url <desktop url> [--label x] [--out f]");

const ws = new WebSocket(cdp);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = (event) => {
    reject(new Error("CDP connection failed", { cause: event }));
  };
});
let nextId = 1;
/** @type {Map<number,{resolve:(value:unknown)=>void,reject:(error:Error)=>void}>} */
const pending = new Map();
/** @type {Error|null} */
let transportFailure = null;
/** @param {unknown} failure */
function failTransport(failure) {
  if (transportFailure) return;
  transportFailure =
    failure instanceof Error ? failure : new Error("CDP transport failed", { cause: failure });
  for (const operation of pending.values()) operation.reject(transportFailure);
  pending.clear();
  ws.close();
}
ws.onerror = failTransport;
ws.onclose = () => {
  failTransport(new Error("CDP connection closed"));
};
/** @param {MessageEvent<unknown>} event */
ws.onmessage = (event) => {
  try {
    const message = z
      .looseObject({ id: z.number().optional(), error: z.unknown(), result: z.unknown() })
      .parse(parseJson(event.data));
    const operation = message.id ? pending.get(message.id) : undefined;
    if (operation && message.id) {
      pending.delete(message.id);
      if (message.error) operation.reject(new Error(JSON.stringify(message.error)));
      else operation.resolve(message.result);
    }
  } catch (error) {
    failTransport(error);
  }
};
/** @param {string} method @param {Record<string,unknown>} [params] @param {string} [sessionId] @returns {Promise<unknown>} */
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    if (transportFailure) {
      reject(transportFailure);
      return;
    }
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
/** @param {number} ms @returns {Promise<void>} */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** `promise`, or a rejection naming `what` after `ms`: a page that never
 *  answers fails the run instead of hanging it. */
/** @template T @param {Promise<T>} promise @param {number} ms @param {string} what @returns {Promise<T>} */
const within = (promise, ms, what) => {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`timed out after ${String(ms)} ms: ${what}`));
      }, ms);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
};
/** Poll an in-page expression until it is truthy; throws with `what`, and
 *  the last error the expression raised, after `ms`. */
/** @param {string} what @param {string} expression @param {number} ms */
const waitFor = async (what, expression, ms = 60000) => {
  const deadline = Date.now() + ms;
  /** @type {unknown} */
  let lastError = null;
  for (;;) {
    const value = await evaluate(expression, Math.max(1000, deadline - Date.now())).catch(
      /** @param {unknown} error */
      (error) => {
        lastError = error;
        return false;
      },
    );
    if (value) return value;
    if (Date.now() > deadline)
      throw new Error(
        `timed out waiting for ${what}${lastError ? ` (last error: ${lastError instanceof Error ? lastError.message : valueText(lastError)})` : ""}`,
      );
    await sleep(100);
  }
};
/** `n` of the page's animation frames. */
/** @param {number} n */
const animationFrames = (n) =>
  evaluate(
    `new Promise((resolve) => { let left = ${String(n)}; const step = () => --left > 0 ? requestAnimationFrame(step) : resolve(true); requestAnimationFrame(step); })`,
    30000,
  );

const { targetInfos } = z
  .object({ targetInfos: z.array(z.looseObject({ type: z.string(), targetId: z.string() })) })
  .parse(await send("Target.getTargets"));
const page = targetInfos.find((t) => t.type === "page");
if (!page) throw new Error("no page target");
const { sessionId } = z.object({ sessionId: z.string() }).parse(
  await send("Target.attachToTarget", {
    targetId: page.targetId,
    flatten: true,
  }),
);
/** @param {string} method @param {Record<string,unknown>} [params] */
const call = (method, params) => send(method, params, sessionId);
/** @param {string} expression @param {number} [ms] @returns {Promise<unknown>} */
const evaluate = async (expression, ms = 180000) => {
  const result = z
    .looseObject({ exceptionDetails: z.unknown(), result: z.looseObject({ value: z.unknown() }) })
    .parse(
      await within(
        call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
        ms,
        `evaluate ${expression.replace(/\s+/g, " ").slice(0, 80)}`,
      ),
    );
  if (result.exceptionDetails)
    throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 400));
  return result.result.value;
};
/** @param {string} type @param {number} x @param {number} y @param {Record<string,unknown>} [extra] */
const mouse = (type, x, y, extra = {}) =>
  call("Input.dispatchMouseEvent", { type, x, y, button: "none", ...extra });

await call("Page.enable");
if (paintTrace)
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("yore.skia.paintTraceDebug", "1"); } catch {}`,
  });
if (damageVerify)
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("yore.skia.damageVerify", "1"); localStorage.setItem("yore.skia.outputDamageVerify", "1"); } catch {}
      window.__damageVerify = { checks: 0, differs: 0, kinds: {}, first: [] };
      window.__outputDamageVerify = { mismatches: 0, overflows: 0, first: [] };
      const warn = console.warn.bind(console);
      console.warn = (...args) => {
        const line = typeof args[0] === "string" ? args[0] : "";
        if (line.startsWith("[skia-output-damage] window effects")) window.__outputDamageVerify.overflows++;
        if (line.startsWith("[skia-output-damage] mismatch")) {
          const v = window.__outputDamageVerify;
          v.mismatches++;
          if (v.first.length < 5) {
            v.first.push(args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" "));
            // The frames before it, as the renderer recorded them.
            (v.recent ??= []).push(window.yoreOutputDamage?.frames().slice(-6) ?? null);
          }
        }
        warn(...args);
      };
      const info = console.info.bind(console);
      console.info = (...args) => {
        const line = typeof args[0] === "string" ? args[0] : "";
        if (line.startsWith("[skia-damage] ")) {
          const v = window.__damageVerify;
          v.checks++;
          const kind = line.split(" ")[1];
          v.kinds[kind] = (v.kinds[kind] || 0) + 1;
          if (line.includes("DIFFERS")) { v.differs++; if (v.first.length < 5) v.first.push(line); }
        }
        info(...args);
      };`,
  });
if (noSnap)
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("yore.desktop.snap", "0"); } catch {}`,
  });
if (gpu)
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("yore.skia.gpuTimerDebug", "1"); } catch {}`,
  });
if (rafTally)
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const raf = window.requestAnimationFrame.bind(window);
      const tally = (window.__rafTally = { callers: {}, reset() { this.callers = {}; } });
      window.requestAnimationFrame = (fn) => {
        const at = performance.now();
        const key = (new Error().stack || "").split("\\n").slice(2, 6).map((l) => l.trim()
          .replace(/[a-z]+:\\/\\/[^/\\s)]+/g, "").replace(/\\?[^:\\s)]*(?=:\\d)/g, "")).join(" <- ");
        const c = (tally.callers[key] ??= { n: 0, last: 0, gaps: [] });
        if (c.last && c.gaps.length < 400) c.gaps.push(Math.round((at - c.last) * 10) / 10);
        c.n++; c.last = at;
        return raf(fn);
      };
    })();`,
  });
const local = Object.fromEntries(
  args("--local")
    .join(",")
    .split(",")
    .filter(Boolean)
    .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
);
if (Object.keys(local).length)
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v); } catch {}`,
  });
await call("Page.navigate", { url });
// The desktop is up: the Skia profiler is installed (the first frame drew),
// the taskbar is laid out and the fonts have loaded.
await waitFor(
  "the desktop",
  `(async () => !!window.yoreSkiaPerformance &&
    (await import('/sdk/platform/display.ts')).controlBounds('yore-taskbar') !== null &&
    (!document.fonts || document.fonts.status === 'loaded'))()`,
);
await animationFrames(10);

const environment = z.looseObject({ viewport: z.tuple([z.number(), z.number()]) }).parse(
  await evaluate(`(() => {
  const c = document.createElement('canvas');
  const g = c.getContext('webgl2') || c.getContext('webgl');
  const e = g && g.getExtension('WEBGL_debug_renderer_info');
  return { renderer: e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown', dpr: devicePixelRatio,
    cores: navigator.hardwareConcurrency, viewport: [innerWidth, innerHeight], ua: navigator.userAgent };
})()`),
);

// Open the app set, each awaited until its window is laid out. Wrench goes
// first, on a blank project file (what its New tab's default, Blank Project,
// makes), so it raises no New-or-Open dialog.
const skip = new Set((arg("--skip", "") ?? "").split(",").filter(Boolean));
const [vw, vh] = environment.viewport;
const laidOut = (id) =>
  `(async () => { const w = (await import('/sdk/system/apps.ts')).appWindows(${JSON.stringify(id)});
    return w.length > 0 && w.every((x) => x.rect().width > 0 && x.rect().height > 0); })()`;
if (!skip.has("wrench")) {
  await evaluate(
    `(async () => {
    const files = await import('/sdk/system/files.ts');
    const model = await import('/sdk/wren/runtime/project-model.ts');
    const path = '/Home/Documents/Wrench/Output Damage Baseline.wrench';
    if (!(await files.stat('/Home/Documents/Wrench'))) await files.mkdir('/Home/Documents/Wrench');
    await files.write(path, { type: 'wrench', creator: 'wrench', body: model.serializeProject(model.emptyProject()) });
    await (await import('/scripts/e2e/agent-open.ts')).agentOpen({ file: path, with: 'wrench' });
  })()`,
    60000,
  );
  await waitFor("Wrench's window", laidOut("wrench"));
}
const apps = [
  "text",
  "calc",
  "clock",
  "glyphs",
  "help",
  "settings-display",
  "tasks",
  "mail",
  "filer",
].filter((id) => !skip.has(id));
for (const app of apps) {
  await evaluate(
    `(async () => (await import('/scripts/e2e/agent-open.ts')).agentOpen({ app: ${JSON.stringify(app)} }))()`,
    60000,
  );
  await waitFor(`${app}'s window`, laidOut(app));
}
await animationFrames(30);

const filer = z
  .looseObject({ left: z.number(), top: z.number(), width: z.number(), height: z.number() })
  .parse(
    await evaluate(`(async () => {
  const apps = await import('/sdk/system/apps.ts');
  const windows = apps.appWindows('filer');
  const r = windows[windows.length - 1].rect();
  return { left: r.left, top: r.top, width: r.width, height: r.height, windows: Object.fromEntries(
    ['text','calc','clock','glyphs','help','settings-display','tasks','mail','wrench','filer'].map((id) => [id, apps.appWindows(id).length])) };
})()`),
  );

await evaluate(`(() => {
  window.__damageFrames = [];
  window.__paintFrames = [];
  window.__outputFrames = [];
  let last = -1, lastPaint = -1, lastOutput = -1;
  window.__damagePoll = setInterval(() => {
    if (window.yoreOutputDamage)
      for (const f of window.yoreOutputDamage.frames()) if (f.frame > lastOutput) { window.__outputFrames.push(f); lastOutput = f.frame; }
    for (const f of window.yoreSkiaPerformance.frames()) if (f.start > last) { window.__damageFrames.push(f); last = f.start; }
    if (window.yoreSkiaPaint)
      for (const f of window.yoreSkiaPaint.frames()) if (f.frame > lastPaint) { window.__paintFrames.push(f); lastPaint = f.frame; }
  }, 750);
})()`);

await evaluate(`(async () => {
  const bus = await import('/sdk/system/bus.ts');
  window.__flashes = [];
  for (const topic of ['yore.network.activity', 'yore.sharing.request'])
    bus.on(topic, () => window.__flashes.push({ topic, at: performance.now() }));
})()`);
const networkState = () =>
  evaluate(
    `import('/sdk/system/yorenet.ts').then((y) => y.networkState.get()).catch((e) => 'unknown: ' + e)`,
  );
// How the window effects' damage went while they ran (Task 10): each
// `outputDamage()` read while a run or wobble was active, bounded or full.
await evaluate(`(async () => {
  const { SkiaWindowEffects } = await import('/sdk/platform/renderer/skia-window-effects.ts');
  const read = SkiaWindowEffects.prototype.outputDamage;
  window.__effectsDamage = { bounded: 0, full: 0 };
  SkiaWindowEffects.prototype.outputDamage = function () {
    const damage = read.call(this);
    if (this.animating) window.__effectsDamage[damage.kind === 'full' ? 'full' : 'bounded']++;
    return damage;
  };
})()`);
/** @param {string} name @param {()=>Promise<void>} drive */
const record = async (name, drive) => {
  const stateBefore = await networkState();
  await evaluate(`window.__effectsDamage = { bounded: 0, full: 0 }`);
  await evaluate(
    `(() => { window.__damageFrames.length = 0; window.__flashes.length = 0; window.__rafTally?.reset();
      ${dumpGlobal ? `window[${JSON.stringify(dumpGlobal)}]?.reset?.();` : ""} window.__paintFrames.length = 0; window.yoreSkiaPaint?.reset(); window.__outputFrames.length = 0;
      window.__outputStart = window.yoreOutputDamage?.frames().at(-1)?.frame ?? -1;
      if (window.__damageVerify) window.__damageVerify = { checks: 0, differs: 0, kinds: {}, first: [] };
      if (window.__outputDamageVerify) window.__outputDamageVerify = { mismatches: 0, overflows: 0, first: [] };
      window.yoreSkiaPerformance.start(); })()`,
  );
  const began = Date.now();
  await drive();
  await sleep(800);
  const trace = paintTrace
    ? await evaluate(
        `JSON.stringify((() => {
          // Every traced frame of the load: the ring, plus what the poll kept.
          const seen = new Set(window.__paintFrames.map((f) => f.frame));
          for (const f of window.yoreSkiaPaint.frames()) if (!seen.has(f.frame)) window.__paintFrames.push(f);
          window.__paintFrames.sort((a, b) => a.frame - b.frame);
          const frames = window.__paintFrames;
          // Why each frame was drawn: the cause kinds (the cause up to its first
          // brace, so one node's applies group), each frame counted once per kind.
          const causeKinds = {};
          for (const f of frames) {
            const kinds = new Set(f.causes.map((c) => c.cause.replace(/\\{.*$/, "").trim()));
            if (!kinds.size) kinds.add("(no cause)");
            for (const k of kinds) causeKinds[k] = (causeKinds[k] || 0) + 1;
          }
          // Window roots that moved during the load: every traced frame's outcome and placement.
          const byRoot = {};
          for (const f of frames) for (const p of f.paints) if (p.kind === "window" && p.geometry)
            (byRoot[p.root] ??= []).push({ frame: f.frame, at: f.at, outcome: p.outcome, detail: p.detail, ...p.geometry });
          const moving = {};
          for (const [root, rows] of Object.entries(byRoot)) {
            if (!rows.some((r) => r.left !== rows[0].left || r.top !== rows[0].top)) continue;
            const tally = {};
            for (const r of rows) {
              const key = r.outcome + (r.changed ? " [" + r.changed + "]" : "");
              tally[key] = (tally[key] || 0) + 1;
            }
            moving[root] = { tally, rows };
          }
          return { summary: window.yoreSkiaPaint.dump(), last: frames.slice(-3), moving,
            frameCauses: { frames: frames.length, causeKinds,
              timeline: frames.map((f) => ({ frame: f.frame, at: Math.round(f.at),
                causes: f.causes.map((c) => c.cause), droppedCauses: f.droppedCauses,
                causeDetail: f.causes.map((c) => ({ cause: c.cause, during: !!c.during, stack: (c.stack || []).join(" <- ") })),
                paints: f.paints.filter((p) => p.outcome !== "reused").map((p) => p.root + " " + p.outcome + (p.detail ? " " + p.detail : "")) })) } };
        })())`,
      )
    : null;
  const verified = damageVerify ? await evaluate(`JSON.stringify(window.__damageVerify)`) : null;
  // The output-damage frames (with either output-damage flag on): the poll's,
  // plus the ring's last ones.
  const outputDamage = parseJson(
    await evaluate(`JSON.stringify((() => {
      if (!window.yoreOutputDamage) return null;
      const seen = new Set(window.__outputFrames.map((f) => f.frame));
      for (const f of window.yoreOutputDamage.frames()) if (!seen.has(f.frame)) window.__outputFrames.push(f);
      window.__outputFrames = window.__outputFrames.filter((f) => f.frame > window.__outputStart);
      const area = (innerWidth * devicePixelRatio) * (innerHeight * devicePixelRatio);
      const t = { frames: 0, full: 0, partial: 0, empty: 0, verifiedMatch: 0, verifiedMismatch: 0, partialFraction: [] };
      for (const f of window.__outputFrames) {
        t.frames++;
        if (f.damage === "full") t.full++;
        else if (!f.damage.length) t.empty++;
        else { t.partial++; t.partialFraction.push(f.damage.reduce((n, r) => n + r.width * r.height, 0) / area); }
        if (f.verified === "match") t.verifiedMatch++;
        if (f.verified === "mismatch") t.verifiedMismatch++;
      }
      const v = t.partialFraction.sort((a, b) => a - b);
      t.partialFraction = v.length ? { p50: v[Math.floor(v.length / 2)], mean: v.reduce((a, b) => a + b, 0) / v.length } : null;
      // Each frame's damage rects (device px) stay in the raw output only.
      const list = window.__outputFrames.map((f) => ({ frame: f.frame, damage: f.damage, verified: f.verified, occlusion: f.occlusion }));
      return { ...t, oracle: window.__outputDamageVerify ?? null, list };
    })())`),
  );
  const effectsDamage = parseJson(await evaluate(`JSON.stringify(window.__effectsDamage)`));
  const dumped = dumpGlobal
    ? parseJson(await evaluate(`JSON.stringify(window[${JSON.stringify(dumpGlobal)}] ?? null)`))
    : undefined;
  const rafCallers = rafTally
    ? parseJson(
        await evaluate(`JSON.stringify(Object.fromEntries(Object.entries(window.__rafTally.callers)
          .map(([k, c]) => { const g = c.gaps.slice().sort((a, b) => a - b);
            return [k, { n: c.n, gapP50: g[Math.floor(g.length / 2)] ?? null, gapMin: g[0] ?? null }]; })))`),
      )
    : undefined;
  const trayFlashes = {
    stateBefore,
    stateAfter: await networkState(),
    flashes: z
      .array(z.object({ topic: z.string(), at: z.number() }))
      .parse(parseJson(await evaluate(`JSON.stringify(window.__flashes)`))),
  };
  // Read before stop(): the GPU times of the last frames arrived during the sleep.
  const gpuTimes = gpu
    ? gpuSchema.parse(
        parseJson(
          await evaluate(`JSON.stringify({ times: window.yoreSkiaPerformance.gpu(),
          timer: window.yoreSkiaGpuTimer ? window.yoreSkiaGpuTimer.dump() : null })`),
        ),
      )
    : null;
  if (gpu && !gpuTimes?.timer)
    throw new Error("--gpu: the page made no GPU timer (no WebGL2 or no timer query)");
  const frames = z.array(frameSchema).parse(
    parseJson(
      await evaluate(`(() => { const f = window.yoreSkiaPerformance.stop(); const seen = new Set(window.__damageFrames.map((x) => x.start));
      for (const x of f) if (!seen.has(x.start)) window.__damageFrames.push(x);
      window.__damageFrames.sort((a, b) => a.start - b.start);
      return JSON.stringify(window.__damageFrames.map((x) => ({ start: x.start, interval: x.interval, duration: x.duration, outcome: x.outcome,
        compose: x.phases.compose && x.phases.compose.duration, present: x.phases.present && x.phases.present.duration,
        acquire: x.phases.acquire && x.phases.acquire.duration, patch: x.phases.patch && x.phases.patch.duration,
        observe: x.phases.observe && x.phases.observe.duration, submit: x.phases.submit && x.phases.submit.duration,
        post: x.phases.post && x.phases.post.duration,
        scheduleDelay: x.scheduleDelay, damage: x.damage }))); })()`),
    ),
  );
  return {
    name,
    wallMs: Date.now() - began,
    frames,
    trayFlashes,
    effectsDamage,
    ...(dumped !== undefined ? { dumped } : {}),
    ...(rafCallers ? { rafTally: rafCallers } : {}),
    ...(trace ? { paintTrace: traceSchema.parse(parseJson(trace)) } : {}),
    ...(verified ? { damageVerify: parseJson(verified) } : {}),
    ...(outputDamage ? { outputDamage } : {}),
    ...(gpuTimes ? { gpu: gpuTimes } : {}),
  };
};
/** @param {readonly (number|null|undefined)[]} values @param {number} q */
const percentile = (values, q) => {
  const v = values
    .filter((x) => typeof x === "number")
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.floor(q * v.length))];
};
/** @param {number|null|undefined} x */
const round = (x) => (x == null ? null : Math.round(x * 100) / 100);
/** @param {Awaited<ReturnType<typeof record>>} result */
const summarize = ({
  name,
  wallMs,
  frames,
  trayFlashes,
  effectsDamage,
  rafTally: rafCallers,
  paintTrace: traced,
  damageVerify: verified,
  outputDamage,
  gpu: timed,
}) => {
  /** @param {"interval"|"duration"|"compose"|"present"} key */
  const stat = (key) => ({
    p50: round(
      percentile(
        frames.map((f) => f[key]),
        0.5,
      ),
    ),
    p95: round(
      percentile(
        frames.map((f) => f[key]),
        0.95,
      ),
    ),
  });
  /** @param {z.infer<typeof frameSchema>} f */
  const afterFlash = (f) =>
    trayFlashes.flashes.some((x) => f.start >= x.at - 1 && f.start <= x.at + 300);
  const flashFrames = frames.filter(afterFlash);
  return {
    name,
    wallMs,
    frames: frames.length,
    presented: frames.filter((f) => f.outcome === "presented").length,
    effectsDamage,
    ...(rafCallers ? { rafTally: rafCallers } : {}),
    trayFlashes: {
      stateBefore: trayFlashes.stateBefore,
      stateAfter: trayFlashes.stateAfter,
      count: trayFlashes.flashes.length,
      topics: trayFlashes.flashes.reduce(
        /** @param {Record<string,number>} t */
        (t, x) => ({ ...t, [x.topic]: (t[x.topic] || 0) + 1 }),
        {},
      ),
      flashFrames: flashFrames.length,
      otherFrames: frames.length - flashFrames.length,
      flashCompose: round(
        percentile(
          flashFrames.map((f) => f.compose),
          0.5,
        ),
      ),
      otherCompose: round(
        percentile(
          frames.filter((f) => !afterFlash(f)).map((f) => f.compose),
          0.5,
        ),
      ),
    },
    // What the presented frames damaged (`yoreSkiaPerformance`'s damage
    // note): frames drawn at buffer age 1, full frames, and the mean damaged
    // fraction of the surface.
    damage: (() => {
      const noted = frames.flatMap((f) => (f.damage ? [f.damage] : []));
      return {
        noted: noted.length,
        age1: noted.filter((f) => f.bufferAge === 1).length,
        full: noted.filter((f) => f.fraction >= 1).length,
        meanFraction: noted.length
          ? Math.round((noted.reduce((n, f) => n + f.fraction, 0) / noted.length) * 1e4) / 1e4
          : null,
      };
    })(),
    interval: stat("interval"),
    duration: stat("duration"),
    compose: stat("compose"),
    present: stat("present"),
    ...(traced
      ? {
          paintTrace: traced.summary,
          frameCauses: {
            frames: traced.frameCauses.frames,
            causeKinds: traced.frameCauses.causeKinds,
            causeKindsPer5s: Object.fromEntries(
              Object.entries(traced.frameCauses.causeKinds).map(([k, n]) => [
                k,
                round((n * 5000) / wallMs),
              ]),
            ),
          },
          moving: Object.fromEntries(
            Object.entries(traced.moving ?? {}).map(([root, { tally }]) => [root, tally]),
          ),
        }
      : {}),
    ...(verified ? { damageVerify: verified } : {}),
    ...(outputDamage ? { outputDamage: { ...outputDamage, list: undefined } } : {}),
    ...(timed
      ? (() => {
          // Only this load's frames (a result keyed by an earlier frame may land after start()).
          const starts = new Set(frames.map((f) => f.start));
          timed = { ...timed, times: timed.times.filter((t) => starts.has(t.start)) };
          // The load's frame span: first frame start to last frame end.
          const ordered = frames.slice().sort((a, b) => a.start - b.start);
          const first = ordered.at(0),
            last = ordered.at(-1);
          const spanMs = first && last ? last.start + (last.duration ?? 0) - first.start : 0;
          const gpuSum = timed.times.reduce((n, t) => n + (t.gpuMs ?? 0), 0);
          return {
            gpuMsPerSecond: spanMs > 0 ? round((gpuSum * 1000) / spanMs) : null,
            gpuUntimedFrames: frames.length - timed.times.length,
            gpu: {
              p50: round(
                percentile(
                  timed.times.map((t) => t.gpuMs),
                  0.5,
                ),
              ),
              p95: round(
                percentile(
                  timed.times.map((t) => t.gpuMs),
                  0.95,
                ),
              ),
            },
            gpuTimedFrames: timed.times.length,
            gpuTimer: { ...timed.timer, recent: undefined },
          };
        })()
      : {}),
  };
};

/** @param {(t:number)=>[number,number]} points @param {Record<string,unknown>} [extra] @param {number} [stepMs] */
const sweep = async (points, extra = {}, stepMs = 16) => {
  /** @type {Promise<unknown>[]} */
  const moves = [];
  const start = Date.now();
  while (Date.now() - start < loadMs) {
    const t = (Date.now() - start) / 1000;
    const [x, y] = points(t);
    // Not awaited: a round trip per move would cap the input rate near 30 Hz.
    const move = mouse(
      "mouseMoved",
      fractional ? x : Math.round(x),
      fractional ? y : Math.round(y),
      extra,
    );
    moves.push(move);
    // Observe rejection immediately while retaining the original promise for the final join.
    move.catch(() => {});
    await sleep(stepMs);
  }
  await Promise.all(moves);
};
const results = [];
// Hover: sweep up and down the Filer places tree, left edge of the window.
if (loads.has("hover"))
  results.push(
    await record("hover filer tree", () =>
      sweep((t) => [
        filer.left + 70 + 40 * Math.sin(t * 1.3),
        filer.top + 90 + 100 * (0.5 + 0.5 * Math.sin(t * 2.1)),
      ]),
    ),
  );
await mouse("mouseMoved", vw - 40, vh - 140);
await sleep(500);
if (loads.has("idle"))
  results.push(
    await record("idle", async () => {
      if (flashMs > 0)
        await evaluate(`import('/sdk/system/bus.ts').then((bus) => {
          window.__flashTimer = setInterval(() => bus.emit('yore.network.activity', 'rx'), ${String(flashMs)});
        })`);
      await sleep(idleMs);
      if (flashMs > 0) await evaluate(`clearInterval(window.__flashTimer)`);
    }),
  );
// Drag: grab the Filer titlebar and sweep the window around.
const gx = filer.left + filer.width / 2 - 120,
  gy = filer.top + 11;
if (loads.has("drag")) {
  await mouse("mouseMoved", gx, gy);
  await mouse("mousePressed", gx, gy, { button: "left", clickCount: 1, buttons: 1 });
  results.push(
    await record("drag window", () =>
      sweep((t) => [gx + 220 * Math.sin(t * 1.7), gy + 120 * (0.5 + 0.5 * Math.sin(t * 1.1))], {
        button: "left",
        buttons: 1,
      }),
    ),
  );
  await mouse("mouseReleased", gx, gy, { button: "left", clickCount: 1 });
}
// Window effects (Task 10): each load loops for --load-ms in the page.
/** @param {string} body */
const inPage = (body) =>
  evaluate(`(async () => {
    const apps = await import('/sdk/system/apps.ts');
    const windows = await import('/sdk/system/windows.ts');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const began = performance.now();
    const filer = () => apps.appWindows('filer').at(-1);
    ${body}
  })()`);
if (loads.has("minimize"))
  results.push(
    await record("genie minimize filer", () =>
      inPage(`while (performance.now() - began < ${String(loadMs)}) {
        windows.minimizeWindow(filer()); await wait(900);
        windows.restoreWindow(filer()); await wait(900);
      }`),
    ),
  );
// Cube (Task 13): the desktop cube between two virtual desktops and back;
// every frame of the transition is full damage (a desktop effect).
if (loads.has("cube"))
  results.push(
    await record("desktop cube", () =>
      inPage(`const desktops = await import('/sdk/system/desktops.ts');
      while (performance.now() - began < ${String(loadMs)}) {
        desktops.nextDesktop(); await wait(1200);
        desktops.prevDesktop(); await wait(1200);
      }`),
    ),
  );
if (loads.has("maximize"))
  results.push(
    await record("maximize and restore filer", () =>
      inPage(`while (performance.now() - began < ${String(loadMs)}) {
        windows.toggleMaximize(filer()); await wait(900);
        windows.toggleMaximize(filer()); await wait(900);
      }`),
    ),
  );
if (loads.has("sheet"))
  results.push(
    await record("sheet on filer", () =>
      inPage(`const { alertDialog } = await import('/sdk/system/dialog.ts');
      while (performance.now() - began < ${String(loadMs)}) {
        const control = new AbortController();
        void alertDialog('A sheet', { parent: filer(), signal: control.signal });
        await wait(1200);
        control.abort();
        await wait(1200);
      }`),
    ),
  );
// Wobble: drag the Filer titlebar with wobbly windows on, letting go and
// grabbing again so the settle frames are in the load too.
if (loads.has("wobble")) {
  await evaluate(`localStorage.setItem("yore.fx.wobbly", "1")`);
  results.push(
    await record("wobble drag", async () => {
      const start = Date.now();
      while (Date.now() - start < loadMs) {
        await mouse("mouseMoved", gx, gy);
        await mouse("mousePressed", gx, gy, { button: "left", clickCount: 1, buttons: 1 });
        const began = Date.now();
        while (Date.now() - began < 900) {
          const t = (Date.now() - began) / 1000;
          void mouse(
            "mouseMoved",
            Math.round(gx + 200 * Math.sin(t * 5)),
            Math.round(gy + 90 * (0.5 + 0.5 * Math.sin(t * 3))),
            {
              button: "left",
              buttons: 1,
            },
          );
          await sleep(16);
        }
        await mouse("mouseReleased", gx, gy, { button: "left", clickCount: 1 });
        await sleep(900);
      }
    }),
  );
  await evaluate(`localStorage.removeItem("yore.fx.wobbly")`);
}
if (loads.has("close"))
  results.push(
    await record("close calc, then tasks", () =>
      inPage(`for (const id of ['calc', 'tasks']) {
        const win = apps.appWindows(id).at(-1);
        if (win) windows.closeWindow(win);
        await wait(1500);
      }`),
    ),
  );
// Non-window roots (Task 11): the taskbar strip and its tray, the Start
// menu, a context menu (a popover root), and a theme switch.
if (loads.has("taskbar"))
  results.push(
    await record("hover taskbar and tray", () =>
      sweep((t) => [vw / 2 + (vw / 2 - 8) * Math.sin(t * 0.9), vh - 14]),
    ),
  );
if (loads.has("start"))
  results.push(
    await record("start menu open, hover, close", async () => {
      const start = Date.now();
      /** @param {number} x @param {number} y */
      const click = async (x, y) => {
        await mouse("mouseMoved", x, y);
        await mouse("mousePressed", x, y, { button: "left", clickCount: 1, buttons: 1 });
        await mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
      };
      while (Date.now() - start < loadMs) {
        await click(24, vh - 14);
        await sleep(400);
        const began = Date.now();
        while (Date.now() - began < 900) {
          const t = (Date.now() - began) / 900;
          void mouse("mouseMoved", 90, Math.round(vh - 50 - 220 * t));
          await sleep(16);
        }
        await click(24, vh - 14);
        await sleep(500);
      }
    }),
  );
if (loads.has("popover"))
  results.push(
    await record("context menu open, hover, close", async () => {
      const start = Date.now();
      const [x, y] = [Math.round(vw / 2), Math.round(vh / 3)];
      while (Date.now() - start < loadMs) {
        await evaluate(`(async () => {
          const { openContextMenu } = await import('/sdk/gui/menu.ts');
          const { Menu } = await import('/sdk/gui/toolkit.ts');
          const { desktopEnvironment } = await import('/sdk/system/environment/internal/ui-environment.ts');
          const menu = new Menu().replaceItems(['One', 'Two', 'Three', 'Four', 'Five'].map((l) => new Menu(l)));
          openContextMenu(${String(x)}, ${String(y)}, menu, desktopEnvironment());
        })()`);
        const began = Date.now();
        while (Date.now() - began < 800) {
          const t = (Date.now() - began) / 800;
          void mouse("mouseMoved", x + 30, Math.round(y + 8 + 100 * t));
          await sleep(16);
        }
        await evaluate(`(async () => {
          const { closeAllMenus } = await import('/sdk/gui/menu.ts');
          const { desktopEnvironment } = await import('/sdk/system/environment/internal/ui-environment.ts');
          closeAllMenus(desktopEnvironment());
        })()`);
        await sleep(500);
      }
    }),
  );
if (loads.has("theme"))
  results.push(
    await record("theme dark/light and accent", async () => {
      const start = Date.now();
      let dark = false;
      while (Date.now() - start < loadMs) {
        dark = !dark;
        await call("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }],
        });
        await evaluate(
          `import('/sdk/system/appearance.ts').then((a) => a.setAccent(${JSON.stringify(dark ? "green" : "purple")}))`,
        );
        await sleep(1200);
      }
      await call("Emulation.setEmulatedMedia", { features: [] });
    }),
  );
// Opaque regions (Task 12). `occlude`: the active Filer and Mail traded
// (inactive windows are 0.92, never opaque), Filer maximized over the Clock
// face (a worker canvas, occluded) and restored, then the top window closed.
// Reports per phase the output-damage frames whose damage meets the Clock
// window (`clockFrames`): ~0 while covered (its worker parked), and again
// some once uncovered (it resumed). `covered`: Filer maximized over the rest
// while Mail's dot pulses behind it; the load is the idle part only.
if (loads.has("occlude"))
  results.push(
    await record("occlude: focus, maximize over the clock, close the top", async () => {
      const phases = await inPage(`
        const mail = apps.appWindows('mail').at(-1);
        const clock = apps.appWindows('clock').at(-1);
        const f = filer();
        const frame = () => window.yoreOutputDamage?.frames().at(-1)?.frame ?? -1;
        const meets = (from, to) => {
          if (!clock || !window.yoreOutputDamage) return null;
          const r = clock.rect(), s = devicePixelRatio;
          const [l, t, rr, b] = [r.left * s, r.top * s, (r.left + r.width) * s, (r.top + r.height) * s];
          // The load's poll keeps every frame (the ring holds 120).
          const seen = new Set(window.__outputFrames.map((x) => x.frame));
          for (const x of window.yoreOutputDamage.frames()) if (!seen.has(x.frame)) window.__outputFrames.push(x);
          return window.__outputFrames.filter((x) => x.frame > from && x.frame <= to)
            .filter((x) => x.damage === 'full' || x.damage.some((d) => d.left < rr && l < d.right && d.top < b && t < d.bottom)).length;
        };
        for (let i = 0; i < 3; i++) { mail?.activate(); await wait(700); f.activate(); await wait(700); }
        clock?.activate(); await wait(600); f.activate(); await wait(600);
        windows.toggleMaximize(f); await wait(1500);
        const covered = frame(); await wait(2500); const coveredEnd = frame();
        windows.toggleMaximize(f); await wait(1500);
        const uncovered = frame(); await wait(2500); const uncoveredEnd = frame();
        const calc = apps.appWindows('calc').at(-1);
        calc?.activate(); await wait(600);
        if (calc) windows.closeWindow(calc);
        await wait(1500);
        return { coveredClockFrames: meets(covered, coveredEnd), uncoveredClockFrames: meets(uncovered, uncoveredEnd) };
      `);
      console.error("occlude phases", JSON.stringify(phases));
    }),
  );
if (loads.has("covered")) {
  await inPage(
    `filer().activate(); await wait(600); windows.toggleMaximize(filer()); await wait(2000);`,
  );
  results.push(await record("filer maximized over the rest", () => sleep(loadMs)));
  await inPage(`windows.toggleMaximize(filer()); await wait(1500);`);
}
let presentCheck = null;
if (presentVerify) {
  const rest = () => mouse("mouseMoved", vw - 40, vh - 140);
  const hoverSweep = () =>
    sweep((t) => [
      filer.left + 70 + 40 * Math.sin(t * 1.3),
      filer.top + 90 + 100 * (0.5 + 0.5 * Math.sin(t * 2.1)),
    ]);
  // Read the visible canvas into the page (`which`), or diff it against `against`.
  /** @param {string} which @param {string} [against] */
  const grab = (which, against) =>
    evaluate(`(() => {
      const c = document.getElementById("yore-skia-desktop");
      const t = document.createElement("canvas");
      t.width = c.width; t.height = c.height;
      const g = t.getContext("2d");
      g.drawImage(c, 0, 0);
      const data = g.getImageData(0, 0, t.width, t.height).data;
      window[${JSON.stringify(which)}] = data;
      ${
        against
          ? `const a = window[${JSON.stringify(against)}];
      let count = 0, max = 0, l = Infinity, tp = Infinity, r = -1, b = -1;
      for (let i = 0; i < data.length; i += 4) {
        const d = Math.max(Math.abs(data[i] - a[i]), Math.abs(data[i + 1] - a[i + 1]),
          Math.abs(data[i + 2] - a[i + 2]), Math.abs(data[i + 3] - a[i + 3]));
        if (d > 1) { count++; max = Math.max(max, d); const p = i / 4, x = p % t.width, y = Math.floor(p / t.width);
          l = Math.min(l, x); tp = Math.min(tp, y); r = Math.max(r, x); b = Math.max(b, y); }
      }
      return { width: t.width, height: t.height, count, max, bbox: count ? [l, tp, r + 1, b + 1] : null };`
          : `return { width: t.width, height: t.height };`
      }
    })()`);
  /** @param {boolean} on */
  const killSwitch = (on) =>
    evaluate(
      on
        ? `localStorage.setItem("yore.skia.outputDamage", "0")`
        : `localStorage.removeItem("yore.skia.outputDamage")`,
    );
  // Partial frames: sweep, come to rest on a tree row (its hover is the last
  // partial frame's change), read what the page shows.
  // The sweep can end on any row, so it then hovers one row and moves to
  // another: that last hover change is surely a partial frame.
  const row = [Math.round(filer.left + 70), Math.round(filer.top + 176)];
  await rest();
  await sleep(500);
  await hoverSweep();
  await mouse("mouseMoved", row[0], Math.round(filer.top + 110));
  await sleep(300);
  await mouse("mouseMoved", row[0], row[1]);
  await sleep(800);
  await grab("__presentPartial");
  // Mark the visible canvas where nothing is damaged, then draw a frame of
  // the same state in full: the mark going away proves the full present ran.
  await evaluate(`(() => { const g = document.getElementById("yore-skia-desktop").getContext("2d");
    g.fillStyle = "#ff00ff"; g.fillRect(0, 0, 6, 6); })()`);
  await killSwitch(true);
  // Away to another row and back: each hover change draws a (full) frame.
  await mouse("mouseMoved", row[0], row[1] - 66);
  await sleep(300);
  await mouse("mouseMoved", row[0], row[1]);
  await sleep(800);
  presentCheck = recordValue.parse(await grab("__presentFull", "__presentPartial"));
  presentCheck.markGone = await evaluate(`(() => { const d = window.__presentFull;
    return !(d[0] === 255 && d[1] === 0 && d[2] === 255); })()`);
  await killSwitch(false);
  console.error("present verify", JSON.stringify(presentCheck));
}
await evaluate(`clearInterval(window.__damagePoll)`);
const filerAfterDrag = await evaluate(`(async () => {
  const apps = await import('/sdk/system/apps.ts');
  const windows = apps.appWindows('filer');
  const r = windows[windows.length - 1].rect();
  return { left: r.left, top: r.top };
})()`);

const summary = {
  label,
  fractional,
  noSnap,
  environment,
  filer,
  filerAfterDrag,
  loadMs,
  ...(presentCheck ? { presentVerify: presentCheck } : {}),
  results: results.map(summarize),
};
if (out) await Bun.write(out, JSON.stringify({ ...summary, raw: results }, null, 1));
console.log(JSON.stringify(summary, null, 1));
ws.close();
