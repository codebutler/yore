# Layout off the main thread — measurement artifacts (#1974)

The probes, prototype and raw outputs behind
[`2026-10-26-layout-off-main-thread-design.md`](2026-10-26-layout-off-main-thread-design.md) § 2,
kept so the numbers can be rerun. Measured against `bb19a3d67` on 2026-10-26.

## Environment and launch

HeadlessChrome 155.0.0.0 (agent-browser), browser Skia renderer, SwiftShader
WebGL, 10 reported cores, dpr 1, `crossOriginIsolated: true`, macOS 27.0.
Load average during the runs: 31 → 24 → 7.8 (CI shares this Mac).

```sh
python3 dev-server.py 8637 &
bunx agent-browser --session l1974 \
  --args "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader" \
  open "http://127.0.0.1:8637/?user=Eric&saver=0&welcome=0&renderer=skia"
bunx agent-browser --session l1974 eval \
  "localStorage.setItem('yore.windows.budgetDebug','1'); localStorage.setItem('yore.canvas.clockDebug','1')"
# reload so both flags take effect, then install the probes:
bunx agent-browser --session l1974 eval "$(cat probe.js)"
bunx agent-browser --session l1974 eval "$(cat hb.js)"
# open an app (the budget table, § 2.1):
bunx agent-browser --session l1974 eval "(async () => { yoreWindowBudget.reset(); \
  await (await import('/scripts/e2e/agent-open.ts')).agentOpen({app:'glyphs'}); \
  await new Promise(r=>setTimeout(r, 6000)); return yoreWindowBudget.rows().slice(0,4); })()"
# per-window flush rows (§ 2.2):
bunx agent-browser --session l1974 eval "__lp.rows()"
# CPU profile across a Glyphs launch (§ 0):
bunx agent-browser --session l1974 profiler start
bunx agent-browser --session l1974 eval "…agentOpen({app:'glyphs'}) then wait 5 s…"
bunx agent-browser --session l1974 profiler stop glyphs.cpuprofile
bun prof.ts glyphs.cpuprofile S.SceneLayout.flush 30
# probe2/3 run synchronously; probe4/5/6 start and store their result in a
# global (globalThis.__p4r / __p5r / __p6r) which is read afterwards, because
# they outlast agent-browser's eval timeout.
```

## Probes

### `probe.js` — per-window flush, Yoga and text time

```js
(async () => {
  if (globalThis.__lp) return "already";
  const R = await import('/sdk/platform/renderer/skia-renderer.ts');
  const S = await import('/sdk/platform/renderer/scene-layout.ts');
  const Y = await import('/sdk/platform/renderer/yoga-layout.ts');
  const lp = globalThis.__lp = { trees: new Set(), per: new Map(), depth: 0, cur: null };
  const stat = (root) => { let s = lp.per.get(root); if (!s) lp.per.set(root, s = { flushes: 0, ms: 0, worst: 0, yoga: 0, text: 0, nodes: 0, passes: 0, worstPasses: 0 }); return s; };
  const tf = R.SkiaTree.prototype.flush;
  R.SkiaTree.prototype.flush = function (...a) { lp.trees.add(this); return tf.apply(this, a); };
  const sf = S.SceneLayout.prototype.flush;
  S.SceneLayout.prototype.flush = function (scene, env) {
    const s = stat(scene.rootId);
    const prev = lp.cur; lp.cur = s;
    const wrap = (fn) => fn && ((...a) => { const t = performance.now(); try { return fn(...a); } finally { s.text += performance.now() - t; } });
    const e2 = { ...env, measureText: wrap(env.measureText), intrinsicText: wrap(env.intrinsicText), inlineParagraph: wrap(env.inlineParagraph) };
    const t = performance.now();
    try { return sf.call(this, scene, e2); } finally {
      const d = performance.now() - t; s.flushes++; s.ms += d; s.worst = Math.max(s.worst, d); s.nodes = scene.size; s.passes += this.lastFlushPasses; s.worstPasses = Math.max(s.worstPasses, this.lastFlushPasses); lp.cur = prev;
    }
  };
  const yc = Y.YogaLayoutBox.prototype.calculate;
  Y.YogaLayoutBox.prototype.calculate = function (...a) { const t = performance.now(); try { return yc.apply(this, a); } finally { if (lp.cur) lp.cur.yoga += performance.now() - t; } };
  lp.reset = () => lp.per.clear();
  lp.rows = () => [...lp.per].map(([root, s]) => { const tree = [...lp.trees].find(t => !t.stopped && t.scene.rootId === root); let title = '?'; try { title = tree?.scene.get(root).state.content.windowFrame ? (tree.scene.get(root).state.semantics?.label ?? '') : ''; } catch {} return { root, title, flushes: s.flushes, ms: +s.ms.toFixed(1), worst: +s.worst.toFixed(1), yogaInclText: +s.yoga.toFixed(1), text: +s.text.toFixed(1), nodes: s.nodes, avgPasses: +(s.passes / Math.max(1, s.flushes)).toFixed(2), worstPasses: s.worstPasses }; }).sort((a, b) => b.ms - a.ms);
  return "installed";
})()
```

### `hb.js` — frame heartbeat and long tasks

```js
(() => {
  if (globalThis.__hb) return 'have';
  const hb = globalThis.__hb = { on: false };
  hb.start = () => { hb.gaps = []; hb.tasks = []; hb.on = true; let prev = performance.now(); const tick = (now) => { if (!hb.on) return; hb.gaps.push(now - prev); prev = now; requestAnimationFrame(tick); }; requestAnimationFrame(tick); hb.obs = new PerformanceObserver(l => { for (const e of l.getEntries()) hb.tasks.push(Math.round(e.duration)); }); hb.obs.observe({ entryTypes: ['longtask'] }); };
  hb.stop = () => { hb.on = false; hb.obs.disconnect(); const g = [...hb.gaps].sort((a, b) => b - a); return { frames: hb.gaps.length, worstGap: Math.round(g[0] ?? 0), gapsOver50: g.filter(x => x > 50).length, gapsOver33: g.filter(x => x > 33.4).length, longTasks: hb.tasks.slice(0, 20), longTaskTotal: hb.tasks.reduce((a, b) => a + b, 0) }; };
  return 'ok';
})()
```

### `probe2.js` — warm hover flush and transport sizes (largest tree)

```js
(async () => {
  const trees = [...__lp.trees].filter(t => !t.stopped).sort((a, b) => b.scene.size - a.scene.size);
  const tree = trees[0];
  const scene = tree.scene;
  const out = { nodes: scene.size };
  // warm flush: hover a different leaf each time
  const leaves = []; scene.walk(n => { if (!n.children.length) leaves.push(n.id); });
  const pathTo = (id) => { const p = []; for (let x = id; x !== null; x = scene.get(x).parent) p.unshift(x); return p; };
  const warm = [];
  for (let i = 0; i < 6; i++) { tree.presentationPath = pathTo(leaves[(i * 97) % leaves.length]); const t = performance.now(); tree.flush(); warm.push(+(performance.now() - t).toFixed(1)); }
  tree.presentationPath = [];
  out.warmHoverFlushMs = warm;
  // snapshot of scene (what a layout worker needs at mount)
  const snap = (id) => { const n = scene.get(id); return { id, kind: n.kind, state: n.state, children: n.children.map(snap) }; };
  let t = performance.now(); const s = snap(scene.rootId); out.snapshotBuildMs = +(performance.now() - t).toFixed(1);
  t = performance.now(); const json = JSON.stringify(s); out.snapshotJsonMs = +(performance.now() - t).toFixed(1); out.snapshotBytes = json.length;
  t = performance.now(); structuredClone(s); out.snapshotCloneMs = +(performance.now() - t).toFixed(1);
  // layout output
  const ids = []; scene.walk(n => ids.push(n.id));
  const full = ids.map(id => tree.layout.get(id));
  t = performance.now(); const fj = JSON.stringify(full); out.outputFullJsonMs = +(performance.now() - t).toFixed(1); out.outputFullBytes = fj.length;
  t = performance.now(); structuredClone(full); out.outputFullCloneMs = +(performance.now() - t).toFixed(1);
  const geo = new Float64Array(ids.length * 9);
  ids.forEach((id, i) => { const n = tree.layout.get(id); geo.set([id, n.rect.left, n.rect.top, n.rect.width, n.rect.height, n.contentRect.left, n.contentRect.top, n.contentRect.width, n.contentRect.height], i * 9); });
  out.outputGeometryBytes = geo.byteLength;
  // round trip through an echo worker
  const w = new Worker(URL.createObjectURL(new Blob([`onmessage = (e) => postMessage(e.data.back === 'geo' ? e.data.geo : 1, e.data.back === 'geo' ? [] : [])`], { type: 'text/javascript' })));
  const rt = (msg) => new Promise(res => { const t0 = performance.now(); w.onmessage = () => res(performance.now() - t0); w.postMessage(msg); });
  await rt({}); 
  const med = async (msg, n = 15) => { const xs = []; for (let i = 0; i < n; i++) xs.push(await rt(msg)); xs.sort((a, b) => a - b); return { med: +xs[n >> 1].toFixed(2), max: +xs[n - 1].toFixed(2) }; };
  out.rtEmpty = await med({});
  out.rtSnapshotIn = await med({ s });
  out.rtFullOutputIn = await med({ full });
  out.rtGeometry = await med({ geo: geo.slice(), back: 'geo' });
  w.terminate();
  return out;
})()
```

### `probe3.js` — what a hover and a scroll change

```js
(async () => {
  const { plainEqual } = await import('/sdk/platform/renderer/plain-equal.ts');
  const tree = [...__lp.trees].filter(t => !t.stopped).sort((a, b) => b.scene.size - a.scene.size)[0];
  const scene = tree.scene;
  const ids = []; scene.walk(n => ids.push(n.id));
  const leaves = ids.filter(id => scene.get(id).children.length === 0);
  const pathTo = (id) => { const p = []; for (let x = id; x !== null; x = scene.get(x).parent) p.unshift(x); return p; };
  const geoKeys = ['rect', 'contentRect', 'checkRect', 'textRect', 'textClipRect', 'transform', 'scrollbarGutter', 'textWrap'];
  const res = [];
  tree.presentationPath = []; tree.flush();
  for (let i = 0; i < 5; i++) {
    const before = new Map(ids.map(id => [id, tree.layout.get(id)]));
    tree.presentationPath = pathTo(leaves[(i * 131 + 7) % leaves.length]);
    tree.flush();
    let changed = 0, geo = 0, style = 0, refSame = 0;
    for (const id of ids) {
      const a = before.get(id), b = tree.layout.get(id);
      if (a === b) { refSame++; continue; }
      if (plainEqual(a, b)) continue;
      changed++;
      const g = geoKeys.some(k => !plainEqual(a[k], b[k]));
      const s = !plainEqual(a.paint, b.paint) || !plainEqual(a.layout, b.layout) || a.hovered !== b.hovered || a.focusVisible !== b.focusVisible;
      if (g) geo++; if (s) style++;
    }
    res.push({ changed, geo, style, refSame });
  }
  // scroll: find a scroller with offset support
  tree.presentationPath = []; tree.flush();
  let scroll = null;
  const scrollers = ids.filter(id => { const l = tree.layout.get(id).layout; return l.overflowY === 'auto' || l.overflowY === 'scroll'; });
  for (const id of scrollers) {
    const m = tree.scrollMetrics(id);
    if (m.scrollHeight > m.height + 50) {
      const before = new Map(ids.map(x => [x, tree.layout.get(x)]));
      const t = performance.now(); tree.scrollTo(id, 0, 40); const ms = performance.now() - t;
      let changed = 0; for (const x of ids) if (!plainEqual(before.get(x), tree.layout.get(x))) changed++;
      tree.scrollTo(id, 0, 0);
      scroll = { scroller: id, scrollMs: +ms.toFixed(1), changed };
      break;
    }
  }
  return { nodes: ids.length, hover: res, scroll };
})()
```

### `probe4.js` — the prototype worker: ready, mount, cold layout, equality, hovers

```js
globalThis.__p4 = (async () => {
  const { createModuleWorker } = await import('/sdk/platform/make-worker.ts');
  const { loadCoreFontAssets } = await import('/sdk/platform/font-assets.ts');
  const { kitModule } = await import('/sdk/platform/drawing/kit-module.ts');
  const { plainEqual } = await import('/sdk/platform/renderer/plain-equal.ts');
  const root = new URL('/', location.href).href;
  kitModule(root); await new Promise(r => setTimeout(r, 1500));
  const shared = kitModule(root);
  let t = performance.now();
  const fonts = await loadCoreFontAssets(async (p) => (await fetch(new URL(p, document.baseURI))).arrayBuffer(), { documentFamilies: true });
  const fontsFetchMs = performance.now() - t;
  const fontBytes = Object.values(fonts.faces).flat().reduce((a, b) => a + b.byteLength, 0);
  const spawn = () => new Promise((res) => { const w = createModuleWorker(new URL('/sdk/platform/renderer/skia-layout-worker.ts', location.href)); w.onmessage = (e) => { if (e.data.type === 'loaded') res(w); }; });
  const call = (w, msg, transfer = []) => new Promise((res, rej) => { const t0 = performance.now(); w.onmessage = (e) => e.data.type === 'error' ? rej(new Error(e.data.error + e.data.stack)) : res({ ...e.data, rtMs: performance.now() - t0 }); w.onerror = (e) => rej(new Error(e.message)); w.postMessage(msg, transfer); });
  const out = { fontsFetchMs: Math.round(fontsFetchMs), fontBytes, sharedModule: !!shared };
  // init without shared module
  let w = await spawn(); t = performance.now();
  let r = await call(w, { type: 'init', root, fonts });
  out.initCold = { rt: Math.round(r.rtMs), kit: Math.round(r.kitMs), fonts: Math.round(r.fontsMs) };
  w.terminate();
  w = await spawn();
  r = await call(w, { type: 'init', root, fonts, kitModule: shared });
  out.initShared = { rt: Math.round(r.rtMs), kit: Math.round(r.kitMs), fonts: Math.round(r.fontsMs) };
  // mount glyphs scene
  const tree = [...__lp.trees].filter(t => !t.stopped).sort((a, b) => b.scene.size - a.scene.size)[0];
  const scene = tree.scene;
  tree.presentationPath = []; tree.flush();
  const snap = (id) => { const n = scene.get(id); return { id, kind: n.kind, state: n.state, children: n.children.map(snap) }; };
  t = performance.now(); const s = snap(scene.rootId);
  const sendT = performance.now(); 
  r = await call(w, { type: 'mount', snapshot: s });
  out.mount = { rt: Math.round(r.rtMs), workerRealize: Math.round(r.ms) };
  const ids = []; scene.walk(n => ids.push(n.id));
  const envOf = () => {
    const pp = new Set(tree.presentationPath);
    const fw = new Set(); for (let id = tree.focus; id !== null && scene.has(id); id = scene.get(id).parent) fw.add(id);
    const inter = [];
    for (const id of ids) {
      const parent = scene.get(id).parent;
      const v = { hovered: pp.has(id), parentHovered: parent !== null && pp.has(parent), pressed: tree.pressed === id || tree.keyPressed === id || tree.checkPressed.has(id) || tree.sliderActive.has(id), focused: tree.focus === id, focusVisible: tree.focus === id && tree.focusVisible, focusWithin: fw.has(id) };
      if (v.hovered || v.parentHovered || v.pressed || v.focused || v.focusWithin) inter.push([id, v]);
    }
    return { metrics: tree.target.environment.metrics, typography: tree.target.environment.typography, frameActive: tree.active, frameClientDecorated: tree.clientDecorated, frameGeometry: tree.effectGeometry ?? undefined, frameOptions: scene.get(scene.rootId).state.content.windowFrame, frameCollapsed: tree.collapsed, frameUnsaved: tree.frameProjectionState?.unsaved ?? false, frameMaximized: tree.frameProjectionState?.maximized ?? false, interaction: inter, scrollOffsets: [...tree.scrollOffsets] };
  };
  const tSend = performance.now();
  r = await call(w, { type: 'layout', env: envOf() });
  out.coldLayout = { rt: Math.round(r.rtMs), workerLayout: Math.round(r.layoutMs), workerDiff: Math.round(r.diffMs), changed: r.changed.length, passes: r.passes, bytes: JSON.stringify(r.changed).length };
  // correctness: compare worker output with main's
  let mismatch = 0, sample = null;
  for (const n of r.changed) { const m = tree.layout.get(n.id); if (!plainEqual({ ...m, transform: [...m.transform] }, { ...n, transform: [...n.transform] })) { mismatch++; if (!sample) sample = { id: n.id, main: JSON.stringify(m).slice(0, 400), worker: JSON.stringify(n).slice(0, 400) }; } }
  out.coldMismatch = mismatch; out.sample = sample;
  // warm hovers
  const leaves = ids.filter(id => scene.get(id).children.length === 0);
  const path = (id) => { const p = []; for (let x = id; x !== null; x = scene.get(x).parent) p.unshift(x); return p; };
  out.hover = [];
  for (let i = 0; i < 6; i++) {
    tree.presentationPath = path(leaves[(i * 211 + 3) % leaves.length]);
    const t1 = performance.now(); tree.flush(); const mainMs = performance.now() - t1;
    const e = envOf(); const t2 = performance.now(); const postStart = performance.now();
    r = await call(w, { type: 'layout', env: e });
    let mm = 0; for (const n of r.changed) { const m = tree.layout.get(n.id); if (!plainEqual({ ...m, transform: [...m.transform] }, { ...n, transform: [...n.transform] })) mm++; }
    out.hover.push({ mainFlush: +mainMs.toFixed(1), rt: +r.rtMs.toFixed(1), worker: +r.layoutMs.toFixed(1), changed: r.changed.length, bytes: JSON.stringify(r.changed).length, mismatch: mm });
  }
  tree.presentationPath = []; tree.flush();
  w.terminate();
  return out;
})().then(v => (globalThis.__p4r = v), e => (globalThis.__p4r = { error: String(e), stack: e.stack }));
```

### `probe5.js` — the main thread while the worker lays Glyphs out

```js
globalThis.__p5r = null;
(async () => {
  const { createModuleWorker } = await import('/sdk/platform/make-worker.ts');
  const { loadCoreFontAssets } = await import('/sdk/platform/font-assets.ts');
  const { kitModule } = await import('/sdk/platform/drawing/kit-module.ts');
  const root = new URL('/', location.href).href;
  const fonts = await loadCoreFontAssets(async (p) => (await fetch(new URL(p, document.baseURI))).arrayBuffer(), { documentFamilies: true });
  const w = await new Promise((res) => { const w = createModuleWorker(new URL('/sdk/platform/renderer/skia-layout-worker.ts', location.href)); w.onmessage = (e) => { if (e.data.type === 'loaded') res(w); }; });
  const call = (msg) => new Promise((res, rej) => { const t0 = performance.now(); w.onmessage = (e) => { const tr = performance.now(); e.data.type === 'error' ? rej(new Error(e.data.error)) : res({ ...e.data, rtMs: tr - t0, recvAt: tr }); }; w.postMessage(msg); });
  await call({ type: 'init', root, fonts, kitModule: kitModule(root) });
  const tree = [...__lp.trees].filter(t => !t.stopped).sort((a, b) => b.scene.size - a.scene.size)[0];
  const scene = tree.scene;
  const snap = (id) => { const n = scene.get(id); return { id, kind: n.kind, state: n.state, children: n.children.map(snap) }; };
  const env = { metrics: tree.target.environment.metrics, typography: tree.target.environment.typography, frameActive: tree.active, frameClientDecorated: tree.clientDecorated, frameGeometry: tree.effectGeometry ?? undefined, frameOptions: scene.get(scene.rootId).state.content.windowFrame, frameCollapsed: tree.collapsed, frameUnsaved: false, frameMaximized: false, interaction: [], scrollOffsets: [...tree.scrollOffsets] };
  const res = [];
  for (let i = 0; i < 3; i++) {
    const s = snap(scene.rootId);
    __hb.start();
    let t = performance.now(); 
    const m = call({ type: 'mount', snapshot: s }); const sendMs = performance.now() - t;
    await m;
    const r = await call({ type: 'layout', env });
    await new Promise(r => setTimeout(r, 200));
    const hb = __hb.stop();
    res.push({ sendMs: +sendMs.toFixed(1), workerLayout: Math.round(r.layoutMs), rt: Math.round(r.rtMs), worstGap: hb.worstGap, longTasks: hb.longTasks, frames: hb.frames });
  }
  // receive-cost only: time between worker post and main handler (approx by clone of same payload)
  w.terminate();
  return res;
})().then(v => (globalThis.__p5r = v), e => (globalThis.__p5r = { error: String(e) }));
'started'
```

### `probe6.js` — layout worker memory

```js
globalThis.__p6r = null;
(async () => {
  const { createModuleWorker } = await import('/sdk/platform/make-worker.ts');
  const { loadCoreFontAssets } = await import('/sdk/platform/font-assets.ts');
  const { kitModule } = await import('/sdk/platform/drawing/kit-module.ts');
  const root = new URL('/', location.href).href;
  const fonts = await loadCoreFontAssets(async (p) => (await fetch(new URL(p, document.baseURI))).arrayBuffer(), { documentFamilies: true });
  const mem = async () => { const m = await performance.measureUserAgentSpecificMemory(); return m.breakdown.filter(b => b.bytes > 0).map(b => ({ mb: +(b.bytes / 1048576).toFixed(1), scope: b.attribution.map(a => a.scope + ':' + (a.url || '').split('/').pop()).join(','), types: b.types.join(',') })); };
  const before = await mem();
  const w = await new Promise((res) => { const w = createModuleWorker(new URL('/sdk/platform/renderer/skia-layout-worker.ts', location.href)); w.onmessage = (e) => { if (e.data.type === 'loaded') res(w); }; });
  await new Promise((res) => { w.onmessage = res; w.postMessage({ type: 'init', root, fonts, kitModule: kitModule(root) }); });
  const tree = [...__lp.trees].filter(t => !t.stopped).sort((a, b) => b.scene.size - a.scene.size)[0];
  const scene = tree.scene;
  const snap = (id) => { const n = scene.get(id); return { id, kind: n.kind, state: n.state, children: n.children.map(snap) }; };
  await new Promise((res) => { w.onmessage = res; w.postMessage({ type: 'mount', snapshot: snap(scene.rootId) }); });
  const env = { metrics: tree.target.environment.metrics, typography: tree.target.environment.typography, frameActive: tree.active, frameClientDecorated: tree.clientDecorated, frameOptions: scene.get(scene.rootId).state.content.windowFrame, frameCollapsed: false, frameUnsaved: false, frameMaximized: false, interaction: [], scrollOffsets: [] };
  await new Promise((res) => { w.onmessage = res; w.postMessage({ type: 'layout', env }); });
  const after = await mem();
  w.terminate();
  return { before: before.filter(b => b.scope.includes('Worker') || b.mb > 5), after: after.filter(b => b.scope.includes('Worker') || b.mb > 5) };
})().then(v => (globalThis.__p6r = v), e => (globalThis.__p6r = { error: String(e) }));
'started'
```

### The prototype worker

```ts
// PHASE-1 PROTOTYPE (#1974): scene layout in a worker, for measurement only.
// Lived at sdk/platform/renderer/skia-layout-worker.ts while measuring (never committed).
import { loadDrawingKit } from "../drawing/canvaskit-surface.ts";
import { SkiaText } from "./skia-text.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type LaidOutNode, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { plainEqual } from "./plain-equal.ts";
import type { RenderSnapshot, WidgetId } from "./types.ts";

const scope = self;
let text: SkiaText | null = null;
let scene: RetainedScene | null = null;
let layout: SceneLayout | null = null;
let previous = new Map<WidgetId, LaidOutNode>();

scope.onmessage = (event: MessageEvent) => {
  handle(event.data).catch((error: unknown) =>
    scope.postMessage({ type: "error", error: String(error), stack: (error as Error)?.stack }),
  );
};
scope.postMessage({ type: "loaded" });
async function handle(data: any) {
  const started = performance.now();
  if (data.type === "init") {
    const kit = await loadDrawingKit({
      root: data.root,
      ...(data.kitModule ? { kitModule: data.kitModule } : {}),
    });
    const kitMs = performance.now() - started;
    text = new SkiaText(kit, data.fonts, { missingGlyphs: () => {} });
    scope.postMessage({ type: "ready", kitMs, fontsMs: performance.now() - started - kitMs });
    return;
  }
  if (data.type === "mount") {
    scene = new RetainedScene(data.snapshot as RenderSnapshot);
    layout = new SceneLayout();
    previous = new Map();
    scope.postMessage({ type: "mounted", ms: performance.now() - started });
    return;
  }
  if (data.type === "layout") {
    const t = text!;
    const v = data.env;
    const interaction = new Map(v.interaction);
    const scroll = new Map(v.scrollOffsets);
    const environment: SceneLayoutEnvironment = {
      metrics: v.metrics,
      typography: v.typography,
      scrollOffset: (id) => scroll.get(id) as { left: number; top: number } | undefined,
      frameActive: v.frameActive,
      frameClientDecorated: v.frameClientDecorated,
      frameGeometry: v.frameGeometry,
      frameOptions: v.frameOptions,
      frameCollapsed: v.frameCollapsed,
      frameUnsaved: v.frameUnsaved,
      frameMaximized: v.frameMaximized,
      measureText: (value, style, width, styled, wrap) =>
        t.measure(value, style, width, styled ? { state: styled } : null, wrap),
      intrinsicText: (value, style, styled) =>
        t.intrinsic(value, style, styled ? { state: styled } : null),
      inlineParagraph: (value, style, width, styled, requests) => {
        const paragraph = t.editingLayout(value, style, width, undefined, styled);
        try {
          const lines = paragraph.getLineMetrics();
          return {
            height: paragraph.height,
            ranges: requests.map(({ start, end }) => {
              const visible = lines.flatMap((line) => {
                const from = Math.max(start, line.startIndex);
                const to = Math.min(end, line.endExcludingWhitespaces);
                return to > from ? paragraph.ranges(from, to) : [];
              });
              return visible.length ? visible : paragraph.ranges(start, end);
            }),
            placeholders: paragraph.placeholders(),
          };
        } finally {
          paragraph.dispose();
        }
      },
      interaction: (id) =>
        (interaction.get(id) as any) ?? {
          hovered: false, parentHovered: false, pressed: false,
          focused: false, focusVisible: false, focusWithin: false,
        },
    };
    layout!.flush(scene!, environment);
    const layoutMs = performance.now() - started;
    const changed: LaidOutNode[] = [];
    const next = new Map<WidgetId, LaidOutNode>();
    scene!.walk((node) => {
      const item = layout!.get(node.id);
      next.set(node.id, item);
      const before = previous.get(node.id);
      if (!before || !plainEqual(before, item)) changed.push(item);
    });
    previous = next;
    const diffMs = performance.now() - started - layoutMs;
    scope.postMessage({ type: "laid-out", layoutMs, diffMs, changed, passes: layout!.lastFlushPasses });
  }
}
```

### `prof.ts` — self time under a function in a Chrome trace

```ts
// usage: bun prof.ts <trace.json> <rootFunctionName> — self time by function under rootName (main thread)
const [file, rootName] = process.argv.slice(2);
const t = JSON.parse(await Bun.file(file).text());
const ev = t.traceEvents as any[];
const mainTid = ev.find((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain")?.tid;
const profiles = new Map<string, { tid: number; nodes: any[]; samples: number[]; deltas: number[] }>();
for (const e of ev) {
  if (e.name === "Profile") profiles.set(e.id, { tid: e.tid, nodes: [], samples: [], deltas: [] });
  if (e.name === "ProfileChunk") {
    const pr = profiles.get(e.id); if (!pr) continue;
    const d = e.args.data;
    if (d.cpuProfile?.nodes) pr.nodes.push(...d.cpuProfile.nodes);
    if (d.cpuProfile?.samples) pr.samples.push(...d.cpuProfile.samples);
    if (d.timeDeltas) pr.deltas.push(...d.timeDeltas);
  }
}
const pr = [...profiles.values()].find((p) => p.tid === mainTid)!;
const nodes = new Map<number, any>(pr.nodes.map((n: any) => [n.id, n]));
const parent = new Map<number, number>();
for (const n of pr.nodes) if (n.parent !== undefined) parent.set(n.id, n.parent);
const self = new Map<number, number>();
for (let i = 0; i < pr.samples.length; i++) self.set(pr.samples[i], (self.get(pr.samples[i]) ?? 0) + (pr.deltas[i + 1] ?? 0) / 1000);
const under = (id: number) => { for (let x: number | undefined = id; x !== undefined; x = parent.get(x)) if (nodes.get(x)?.callFrame.functionName === rootName) return true; return false; };
const by = new Map<string, number>(); let total = 0;
for (const [id, ms] of self) { if (!under(id)) continue; const cf = nodes.get(id).callFrame; const k = `${cf.functionName || "(anon)"} ${String(cf.url).split("/").pop()}:${cf.lineNumber + 1}`; by.set(k, (by.get(k) ?? 0) + ms); total += ms; }
console.log(`total self under ${rootName}: ${total.toFixed(1)} ms`);
for (const [k, v] of [...by].sort((a, b) => b[1] - a[1]).slice(0, Number(process.argv[4] ?? 40))) console.log(v.toFixed(1).padStart(8), k);
```

## Raw outputs

Window budget across opening each app (rows: window, recent, worst frame,
worst slice, kind, layout, text, paint, total ms):

```text
help:      Help 102 / 50.3 / 22 update / layout 37.8 text 17.3 paint 41.2
           desktop 154.5 / 116.3 / 116.3 paint ; yore-taskbar 25.6 / 6.4 / 2.3 paint
glyphs:    Glyphs 969.8 / 575.1 / 238.2 update / layout 264.5 text 4.1 paint 383.3
           desktop 74.6 ; Help 65.1 ; yore-taskbar 42.9 (layout 20.2, worst slice 4.1)
internals: Internals 72.1 / 24.9 / 9.9 update / layout 37 text 3.8 paint 24.3
```

`__lp.rows()` across a Glyphs launch (two runs):

```json
[{"root":11602,"flushes":6,"ms":243.7,"worst":206.4,"yogaInclText":13,"text":0.4,"nodes":5493,"avgPasses":2.17,"worstPasses":3},
 {"root":409,"flushes":88,"ms":46.4,"worst":1.5,"yogaInclText":0.6,"text":0,"nodes":70,"avgPasses":1.02,"worstPasses":2}]
[{"root":17105,"flushes":6,"ms":202.6,"worst":169.2,"yogaInclText":11.9,"text":0.2,"nodes":5493,"avgPasses":2.17,"worstPasses":3},
 {"root":409,"flushes":34,"ms":22.3,"worst":2,"yogaInclText":0.6,"text":0,"nodes":70,"avgPasses":1.06,"worstPasses":2}]
```

`__lp.rows()` after opening Help, Settings and Filer (Glyphs already open):

```json
[{"root":409,"title":"surface:","flushes":86,"ms":69.2,"worst":1.9,"yogaInclText":2.9,"text":1.9,"nodes":78,"avgPasses":1.19,"worstPasses":2},
 {"root":22608,"title":"application-window:","flushes":1,"ms":44.2,"worst":44.2,"yogaInclText":0,"text":0,"nodes":5493,"avgPasses":1,"worstPasses":1},
 {"root":28111,"title":"application-window:","flushes":9,"ms":40.2,"worst":15.5,"yogaInclText":2.9,"text":1.5,"nodes":326,"avgPasses":1.89,"worstPasses":3},
 {"root":28443,"title":"application-window:","flushes":9,"ms":30,"worst":6.2,"yogaInclText":4.5,"text":3.5,"nodes":174,"avgPasses":2.11,"worstPasses":4},
 {"root":28811,"title":"application-window:","flushes":8,"ms":29.5,"worst":8.5,"yogaInclText":3.1,"text":2.1,"nodes":228,"avgPasses":1.63,"worstPasses":3}]
```

`prof.ts glyphs.cpuprofile S.SceneLayout.flush 30` (the wrapper's name; self
time in ms under it, one Glyphs launch):

```text
total self under S.SceneLayout.flush: 205.0 ms
    33.8 flush scene-layout.ts:256
    12.8 S.SceneLayout.flush undefined:11
    11.4 dispatchSetter yoga.mjs:1042
     9.8 resolveWidgetStyle widget-defaults.ts:1024
     9.3 _optionalChain scene-layout.ts:1
     9.3 plainEqual plain-equal.ts:11
     8.3 update yoga-layout.ts:187
     8.2 _optionalChain yoga-layout.ts:1
     7.3 plainClone plain-equal.ts:38
     6.7 _nullishCoalesce scene-layout.ts:1
     6.4 #applyStyle yoga-layout.ts:225
     5.7 defined widget-defaults.ts:1015
     5.5 _nullishCoalesce yoga-layout.ts:1
     4.2 #decideScrollbars scene-layout.ts:1255
     3.2 (anon) scene-layout.ts:1
     3.2 _optionalChain widget-defaults.ts:1
     2.1 present skia-renderer.ts:1427
     2.0 wasm-function[47] 0008cc4e:1
     2.0 setPosition yoga.mjs:1196
     1.8 js-to-wasm:iif: 0008cc4e:1
     1.6 widgetPaintContext widget-defaults.ts:982
     1.5 setPadding yoga.mjs:1388
     1.4 setGap yoga.mjs:1397
     1.2 wasm-function[550] 0008cc4e:1
     1.2 wasm-function[554] 0008cc4e:1
     1.2 wasm-function[560] 0008cc4e:1
     1.2 setMargin yoga.mjs:1229
     1.2 has retained-scene.ts:67
     1.2 traverse retained-scene.ts:218
     1.0 wasm-function[483] 0008cc4e:1
```

`probe2.js`:

```json
{"nodes":5493,"outputFullBytes":4313398,"outputFullCloneMs":37.9,"outputFullJsonMs":11.2,"outputGeometryBytes":395496,
 "rtEmpty":{"max":0.06,"med":0.03},"rtFullOutputIn":{"max":72.73,"med":28.72},"rtGeometry":{"max":0.26,"med":0.18},
 "rtSnapshotIn":{"max":29.53,"med":26.45},"snapshotBuildMs":0.5,"snapshotBytes":2941872,"snapshotCloneMs":32.9,
 "snapshotJsonMs":10.3,"warmHoverFlushMs":[33.1,29.8,30.1,30.8,31.2,30.4]}
```

`probe3.js`:

```json
{"hover":[{"changed":6,"geo":0,"refSame":0,"style":6},{"changed":9,"geo":0,"refSame":0,"style":9},{"changed":4,"geo":0,"refSame":0,"style":4},
 {"changed":4,"geo":0,"refSame":0,"style":4},{"changed":4,"geo":0,"refSame":0,"style":4}],"nodes":5493,
 "scroll":{"changed":5425,"scrollMs":39.3,"scroller":17130}}
```

Heartbeat (`hb.js`): idle control, Glyphs launch, 30 hovers one per frame:

```json
{"frames":240,"gapsOver33":0,"gapsOver50":0,"longTaskTotal":0,"longTasks":[],"worstGap":17}
{"frames":117,"gapsOver33":14,"gapsOver50":12,"longTaskTotal":625,"longTasks":[625],"worstGap":617}
{"frames":50,"gapsOver33":3,"gapsOver50":1,"longTaskTotal":165,"longTasks":[100,65],"worstGap":100}
```

`probe4.js` (after the `loaded` handshake was added):

```json
{"fontsFetchMs":27,"fontBytes":3730840,"sharedModule":true,"initCold":{"rt":48,"kit":30,"fonts":16},
 "initShared":{"rt":31,"kit":13,"fonts":16},"mount":{"rt":34,"workerRealize":4},
 "coldLayout":{"rt":295,"workerLayout":246,"workerDiff":2,"changed":5493,"passes":3,"bytes":4313400},
 "coldMismatch":0,"sample":null,
 "hover":[{"mainFlush":74.8,"rt":130.9,"worker":49.1,"changed":4,"bytes":3862,"mismatch":4},
          {"mainFlush":34.9,"rt":58.8,"worker":49.9,"changed":9,"bytes":7120,"mismatch":0},
          {"mainFlush":36.6,"rt":49.4,"worker":40.1,"changed":4,"bytes":3266,"mismatch":0},
          {"mainFlush":41.3,"rt":43.6,"worker":34.5,"changed":4,"bytes":3216,"mismatch":0},
          {"mainFlush":32.9,"rt":39.4,"worker":31.2,"changed":4,"bytes":3216,"mismatch":0},
          {"mainFlush":34.2,"rt":39,"worker":31,"changed":4,"bytes":3216,"mismatch":0}]}
```

`probe5.js` (three runs):

```json
[{"sendMs":10.7,"workerLayout":248,"rt":260,"worstGap":17,"longTasks":[],"frames":32},
 {"sendMs":10.4,"workerLayout":180,"rt":192,"worstGap":33,"longTasks":[],"frames":52},
 {"sendMs":10.9,"workerLayout":195,"rt":208,"worstGap":17,"longTasks":[],"frames":84}]
```

`probe6.js` (`measureUserAgentSpecificMemory`, JavaScript, MB; the new
dedicated worker is the layout worker):

```text
before: Window 157.3, workers 18.2, 18.2, 0.8; Window canvas 11.3
after:  Window 133.4, layout worker 50.5, workers 18.2, 18.2, 0.8; shared 25; canvas 11.3
```

The early-message drop (a module worker importing Yoga): three messages
posted right after `new Worker`, a fourth three seconds later; only the
fourth was handled (`["loaded:", "error:TypeError: Cannot read propert…"]`,
the error being the fourth message's deliberate `snapshot: null`).
