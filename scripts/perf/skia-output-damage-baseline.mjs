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
//
// --gpu turns on `yore.skia.gpuTimerDebug` before the page loads: each
// profiled frame's GL work, acquire to the surface flush, is wrapped in a
// WebGL2 TIME_ELAPSED query (EXT_disjoint_timer_query_webgl2, exposed on the
// cross-origin-isolated page; gpu-frame-timer.ts). Each load then reports the
// GPU time per frame (`gpu`, p50/p95 ms) and how many frames got one. It
// covers the page's CanvasKit context only: not the 2D copy into the visible
// canvas, not Chrome's compositor. The script fails if the page has no timer.
//
// --fractional sends the hover and drag sweeps' pointer positions unrounded
// (CDP takes fractional CSS pixels), so a dragged window moves by fractions
// of a device pixel. --no-snap turns the desktop's grid snap off
// (`yore.desktop.snap`), so the drag follows the pointer with no elastic
// offset. With --paint-trace, each load also reports `moving`: per window
// root whose position changed, the outcome of every traced frame with its
// position, device-pixel phase and changed inputs, and a tally.
//
// Wrench opens a New-or-Open dialog that agentOpen awaits, so it is opened
// without awaiting and its "Open" button is clicked.
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : process.argv[i + 1];
};
const cdp = arg("--cdp"),
  url = arg("--url"),
  label = arg("--label", "run"),
  out = arg("--out"),
  loadMs = Number(arg("--load-ms", "5000")),
  paintTrace = process.argv.includes("--paint-trace"),
  damageVerify = process.argv.includes("--damage-verify"),
  gpu = process.argv.includes("--gpu"),
  fractional = process.argv.includes("--fractional"),
  noSnap = process.argv.includes("--no-snap");
if (!cdp || !url)
  throw new Error("usage: --cdp <ws url> --url <desktop url> [--label x] [--out f]");

const ws = new WebSocket(cdp);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let nextId = 1;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolve(message.result);
  }
};
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const { targetInfos } = await send("Target.getTargets");
const page = targetInfos.find((t) => t.type === "page");
if (!page) throw new Error("no page target");
const { sessionId } = await send("Target.attachToTarget", {
  targetId: page.targetId,
  flatten: true,
});
const call = (method, params) => send(method, params, sessionId);
const evaluate = async (expression) => {
  const result = await call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails)
    throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 400));
  return result.result.value;
};
const mouse = (type, x, y, extra = {}) =>
  call("Input.dispatchMouseEvent", { type, x, y, button: "none", ...extra });

await call("Page.enable");
if (paintTrace)
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("yore.skia.paintTraceDebug", "1"); } catch {}`,
  });
if (damageVerify)
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("yore.skia.damageVerify", "1"); } catch {}
      window.__damageVerify = { checks: 0, differs: 0, kinds: {}, first: [] };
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
await call("Page.navigate", { url });
await sleep(9000);

const environment = await evaluate(`(() => {
  const c = document.createElement('canvas');
  const g = c.getContext('webgl2') || c.getContext('webgl');
  const e = g && g.getExtension('WEBGL_debug_renderer_info');
  return { renderer: e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown', dpr: devicePixelRatio,
    cores: navigator.hardwareConcurrency, viewport: [innerWidth, innerHeight], ua: navigator.userAgent };
})()`);

// Open the app set. Wrench goes first: it raises a New-or-Open dialog that
// agentOpen awaits, so it is opened without awaiting and the dialog's "Open"
// button (centred in the work area above the 28px taskbar, at +250,+215) is clicked until it opens.
const skip = new Set(arg("--skip", "").split(",").filter(Boolean));
const wrenchWindows = () =>
  evaluate(`import('/sdk/system/apps.ts').then((a) => a.appWindows('wrench').length)`);
const [vw, vh] = environment.viewport;
if (!skip.has("wrench")) {
  await evaluate(
    `(async () => { const open = (await import('/scripts/e2e/agent-open.ts')).agentOpen; void open({ app: 'wrench' }); })()`,
  );
  for (let attempt = 0; attempt < 6 && !(await wrenchWindows()); attempt++) {
    await sleep(2500);
    const x = vw / 2 + 250,
      y = (vh - 28) / 2 + 215; // the 28px taskbar is not part of the work area
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y, { button: "left", clickCount: 1 });
    await mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
    await sleep(1500);
  }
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
await evaluate(`(async () => {
  const open = (await import('/scripts/e2e/agent-open.ts')).agentOpen;
  for (const app of ${JSON.stringify(apps)}) {
    await open({ app });
    await new Promise((r) => setTimeout(r, 600));
  }
})()`);
await sleep(4000);

const filer = await evaluate(`(async () => {
  const apps = await import('/sdk/system/apps.ts');
  const windows = apps.appWindows('filer');
  const r = windows[windows.length - 1].rect();
  return { left: r.left, top: r.top, width: r.width, height: r.height, windows: Object.fromEntries(
    ['text','calc','clock','glyphs','help','settings-display','tasks','mail','wrench','filer'].map((id) => [id, apps.appWindows(id).length])) };
})()`);

await evaluate(`(() => {
  window.__damageFrames = [];
  let last = -1;
  window.__damagePoll = setInterval(() => {
    for (const f of window.yoreSkiaPerformance.frames()) if (f.start > last) { window.__damageFrames.push(f); last = f.start; }
  }, 750);
})()`);

const record = async (name, drive) => {
  await evaluate(
    `(() => { window.__damageFrames.length = 0; window.yoreSkiaPaint?.reset();
      if (window.__damageVerify) window.__damageVerify = { checks: 0, differs: 0, kinds: {}, first: [] };
      window.yoreSkiaPerformance.start(); })()`,
  );
  const began = Date.now();
  await drive();
  await sleep(800);
  const trace = paintTrace
    ? await evaluate(
        `JSON.stringify((() => {
          const frames = window.yoreSkiaPaint.frames();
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
          return { summary: window.yoreSkiaPaint.dump(), last: frames.slice(-3), moving };
        })())`,
      )
    : null;
  const verified = damageVerify ? await evaluate(`JSON.stringify(window.__damageVerify)`) : null;
  // Read before stop(): the GPU times of the last frames arrived during the sleep.
  const gpuTimes = gpu
    ? JSON.parse(
        await evaluate(`JSON.stringify({ times: window.yoreSkiaPerformance.gpu(),
          timer: window.yoreSkiaGpuTimer ? window.yoreSkiaGpuTimer.dump() : null })`),
      )
    : null;
  if (gpu && !gpuTimes.timer)
    throw new Error("--gpu: the page made no GPU timer (no WebGL2 or no timer query)");
  const frames = JSON.parse(
    await evaluate(`(() => { const f = window.yoreSkiaPerformance.stop(); const seen = new Set(window.__damageFrames.map((x) => x.start));
      for (const x of f) if (!seen.has(x.start)) window.__damageFrames.push(x);
      window.__damageFrames.sort((a, b) => a.start - b.start);
      return JSON.stringify(window.__damageFrames.map((x) => ({ start: x.start, interval: x.interval, duration: x.duration, outcome: x.outcome,
        compose: x.phases.compose && x.phases.compose.duration, present: x.phases.present && x.phases.present.duration,
        acquire: x.phases.acquire && x.phases.acquire.duration, patch: x.phases.patch && x.phases.patch.duration,
        scheduleDelay: x.scheduleDelay }))); })()`),
  );
  return {
    name,
    wallMs: Date.now() - began,
    frames,
    ...(trace ? { paintTrace: JSON.parse(trace) } : {}),
    ...(verified ? { damageVerify: JSON.parse(verified) } : {}),
    ...(gpuTimes ? { gpu: gpuTimes } : {}),
  };
};
const percentile = (values, q) => {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.floor(q * v.length))];
};
const round = (x) => (x === null ? null : Math.round(x * 100) / 100);
const summarize = ({
  name,
  wallMs,
  frames,
  paintTrace: traced,
  damageVerify: verified,
  gpu: timed,
}) => {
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
  return {
    name,
    wallMs,
    frames: frames.length,
    presented: frames.filter((f) => f.outcome === "presented").length,
    interval: stat("interval"),
    duration: stat("duration"),
    compose: stat("compose"),
    present: stat("present"),
    ...(traced
      ? {
          paintTrace: traced.summary,
          moving: Object.fromEntries(
            Object.entries(traced.moving ?? {}).map(([root, { tally }]) => [root, tally]),
          ),
        }
      : {}),
    ...(verified ? { damageVerify: verified } : {}),
    ...(timed
      ? (() => {
          // Only this load's frames (a result keyed by an earlier frame may land after start()).
          const starts = new Set(frames.map((f) => f.start));
          timed = { ...timed, times: timed.times.filter((t) => starts.has(t.start)) };
          return {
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

const sweep = async (points, extra = {}, stepMs = 16) => {
  const start = Date.now();
  while (Date.now() - start < loadMs) {
    const t = (Date.now() - start) / 1000;
    const [x, y] = points(t);
    // Not awaited: a round trip per move would cap the input rate near 30 Hz.
    void mouse("mouseMoved", fractional ? x : Math.round(x), fractional ? y : Math.round(y), extra);
    await sleep(stepMs);
  }
};
const results = [];
// Hover: sweep up and down the Filer places tree, left edge of the window.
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
results.push(await record("idle", () => sleep(loadMs)));
// Drag: grab the Filer titlebar and sweep the window around.
const gx = filer.left + filer.width / 2 - 120,
  gy = filer.top + 11;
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
  results: results.map(summarize),
};
if (out) await Bun.write(out, JSON.stringify({ ...summary, raw: results }, null, 1));
console.log(JSON.stringify(summary, null, 1));
ws.close();
