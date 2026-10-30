// Agent-browser eval --stdin setup for raw-CDP paired Glyphs clicks.
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
  const { windowFrameNode } = await import("/sdk/gui/internal/window-frame/frame-node.ts");
  const { windowBudget } = await import("/sdk/platform/window-budget.ts");
  const { windowPresentationHeld } = await import("/sdk/platform/window-work.ts");
  const { SkiaWidgetRenderer, SkiaTree } = await import("/sdk/platform/renderer/skia-renderer.ts");
  if (!document.querySelector("#yore-skia-desktop")) throw new Error("Skia canvas missing");
  const find = (node, test) => {
    if (test(node)) return node;
    for (const child of node.childNodes) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  };
  const controls = {};
  const variant = localStorage.getItem("yore.experiment.workerExpiredHold") ?? "root-only";
  if (!["frame-start", "rearm", "root-only"].includes(variant))
    throw new Error(`Unknown expired-hold variant ${variant}`);
  localStorage.setItem("yore.apps.workerTraceDebug", "1");
  for (const [mode, id, left] of [
    ["control", "glyphs-mailbox-control", 20],
    ["candidate", "glyphs-mailbox-candidate", 660],
    ["main", "glyphs-main-control", 1300],
  ]) {
    if (!apps.appWindows(id).length) {
      localStorage.setItem("yore.apps.frameMailbox", "1");
      localStorage.setItem("yore.apps.immediateWorkerInput", mode === "candidate" ? "1" : "0");
      await apps.openApp(id);
    }
    let win;
    let grid;
    for (let attempt = 0; attempt < 200; attempt++) {
      win = apps.appWindows(id)[0];
      grid = win && find(win, (node) => node.childNodes.length > 100);
      if (grid?.childNodes.length >= 24) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!win || !grid || grid.childNodes.length < 24) throw new Error(`${id} not ready`);
    win.setGeometry({ left, top: 60 });
    controls[mode] = {
      id,
      left: win.frame().left,
      win,
      grid,
      frameId: windowFrameNode(win).id,
      clicks: 0,
    };
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  controls.control.win.activate();
  controls.candidate.win.activate();
  controls.main.win.activate();
  const draws = [];
  const rendererPrototype = SkiaWidgetRenderer.prototype;
  const originalDrawSurface = rendererPrototype.drawSurface;
  const treePrototype = SkiaTree.prototype;
  const originalPaintCached = treePrototype.paintCached;
  let activeDraw = null;
  treePrototype.paintCached = function (...args) {
    const start = performance.now();
    try {
      return originalPaintCached.apply(this, args);
    } finally {
      activeDraw?.paints.push({ root: this.scene.rootId, start, end: performance.now() });
    }
  };
  rendererPrototype.drawSurface = function (...args) {
    const draw = {
      start: performance.now(),
      end: null,
      result: null,
      roots: args[1].map((tree) => tree.scene.rootId),
      heldRoots: args[1]
        .filter((tree) => windowPresentationHeld(tree.scene.rootId))
        .map((tree) => tree.scene.rootId),
      paints: [],
    };
    const previous = activeDraw;
    activeDraw = draw;
    try {
      draw.result = originalDrawSurface.apply(this, args);
      return draw.result;
    } finally {
      draw.end = performance.now();
      activeDraw = previous;
      draws.push(draw);
      if (draws.length > 1000) draws.splice(0, 500);
    }
  };
  const frames = [];
  const previousKinds = new Map();
  let lastBudgetAt = performance.now();
  const stopBudget = windowBudget().subscribe((frame) => {
    const lastDraw = draws.at(-1);
    frames.push({
      at: frame.at,
      draw: lastDraw && lastDraw.end > lastBudgetAt ? lastDraw : null,
      totalMs: frame.chargedMs + frame.desktopMs,
      desktopMs: frame.desktopMs,
      windows: frame.windows.map((row) => {
        const previous = previousKinds.get(row.frameId) ?? {};
        const kinds = Object.fromEntries(
          Object.entries(row.byKind).map(([kind, value]) => [kind, value - (previous[kind] ?? 0)]),
        );
        previousKinds.set(row.frameId, row.byKind);
        return {
          id: row.frameId,
          ms: row.lastFrameMs,
          paintMs: kinds.paint ?? 0,
          held: windowPresentationHeld(row.frameId),
        };
      }),
    });
    lastBudgetAt = frame.at;
    if (frames.length > 1000) frames.splice(0, 500);
  });
  const longTasks = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      longTasks.push({ start: entry.startTime, end: entry.startTime + entry.duration });
  });
  observer.observe({ entryTypes: ["longtask"] });
  let current = null;
  const onUp = (event) => {
    if (!current) return;
    current.inputAt = event.timeStamp;
    current.captureAt = performance.now();
    current.trusted = event.isTrusted;
  };
  document.addEventListener("pointerup", onUp, true);
  const samples = [];
  globalThis.__glyphsRealPaired = {
    samples,
    prepare(mode, index) {
      if (current) throw new Error("Previous click still active");
      const control = controls[mode];
      if (!control) throw new Error(`Unknown mode ${mode}`);
      control.win.activate();
      globalThis.__unheldPatchDrainRoot = mode === "candidate" ? control.frameId : null;
      globalThis.__rearmHoldRoot =
        mode === "candidate" && variant === "rearm" ? control.frameId : null;
      globalThis.__rootOnlyDrainRoot =
        mode === "candidate" && variant === "root-only" ? control.frameId : null;
      const tileIndex = 1 + (control.clicks++ % 9);
      let changed;
      const updated = new Promise((resolve) => (changed = resolve));
      let actualTileIndex = null;
      const observed = [];
      for (let i = 0; i < 12; i++) {
        const semantics = widgetKernel(control.grid.childNodes[i]).state.semantics;
        const original = Object.getOwnPropertyDescriptor(semantics, "selected");
        const before = semantics.selected;
        let value = before;
        Object.defineProperty(semantics, "selected", {
          configurable: true,
          enumerable: true,
          get: () => value,
          set(next) {
            value = next;
            if (next === true && before !== true && actualTileIndex === null) {
              actualTileIndex = i;
              changed(performance.now());
            }
          },
        });
        observed.push({ semantics, original, value: () => value });
      }
      const ringStart =
        globalThis.yoreAppWorkers?.handles.get(`glyphs-mailbox-${mode}`)?.stats.frameMailboxWins ??
        0;
      current = {
        mode,
        index,
        control,
        observed,
        actualTileIndex: () => actualTileIndex,
        updated,
        ringStart,
        midStart: globalThis.__midFramePatchDrainCount ?? 0,
        inputAt: null,
        captureAt: null,
        trusted: false,
      };
      const x = control.left + 185 + tileIndex * 36;
      const y = control.win.frame().top + 82;
      const frame = control.win.frame();
      if (x < frame.left || x >= frame.right || y < frame.top || y >= frame.bottom)
        throw new Error(`Click target outside ${mode} frame`);
      return { x, y };
    },
    async finish() {
      const click = current;
      if (!click) throw new Error("No click active");
      const changedAt = await Promise.race([
        click.updated,
        new Promise((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      for (const { semantics, original, value } of click.observed) {
        if (original && "value" in original)
          Object.defineProperty(semantics, "selected", { ...original, value: value() });
        else if (original) Object.defineProperty(semantics, "selected", original);
        else Object.defineProperty(semantics, "selected", { value: value(), writable: true });
      }
      const presented = () =>
        frames.find(
          (frame) =>
            changedAt !== null &&
            frame.draw?.result === true &&
            frame.at >= changedAt &&
            frame.windows.some(
              (row) => row.id === click.control.frameId && !row.held && row.paintMs > 0,
            ),
        );
      const deadline = performance.now() + 3000;
      while (changedAt !== null && !presented() && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 8));
      const frame = presented();
      const row = frame?.windows.find((item) => item.id === click.control.frameId);
      const firstEligibleDraw = draws.find(
        (entry) =>
          changedAt !== null &&
          entry.result === true &&
          entry.roots.includes(click.control.frameId) &&
          (entry.start >= changedAt ||
            entry.paints.some(
              (paint) => paint.root === click.control.frameId && paint.start >= changedAt,
            )),
      );
      const presentDraw = frame?.draw;
      const ringWins =
        (globalThis.yoreAppWorkers?.handles.get(`glyphs-mailbox-${click.mode}`)?.stats
          .frameMailboxWins ?? 0) - click.ringStart;
      const firstEligibleFrame = !!presentDraw && presentDraw === firstEligibleDraw;
      const sample = {
        mode: click.mode,
        index: click.index,
        actualTileIndex: click.actualTileIndex(),
        trusted: click.trusted,
        inputAt: click.inputAt,
        captureAt: click.captureAt,
        changedAt,
        inputTrace: (() => {
          const traces = globalThis.yoreAppWorkers?.handles.get(click.control.id)?.stats
            .inputTraces;
          const inputWallAt = performance.timeOrigin + (click.inputAt ?? 0);
          return (
            traces?.findLast(
              (trace) => trace.relayAt >= inputWallAt && trace.relayAt < inputWallAt + 50,
            ) ?? null
          );
        })(),
        presentAt: frame?.at ?? null,
        clickToPresent: frame && click.inputAt !== null ? frame.at - click.inputAt : null,
        clickToUpdate:
          changedAt !== null && click.inputAt !== null ? changedAt - click.inputAt : null,
        frameTotalMs: frame?.totalMs ?? null,
        frameWindowMs: row?.ms ?? null,
        otherWindowMs: frame && row ? frame.totalMs - row.ms - frame.desktopMs : null,
        firstEligibleFrame,
        presentDrawStart: presentDraw?.start ?? null,
        presentDrawEnd: presentDraw?.end ?? null,
        firstEligibleDrawStart: firstEligibleDraw?.start ?? null,
        presentDrawTargetPaints:
          presentDraw?.paints.filter((paint) => paint.root === click.control.frameId) ?? [],
        drawTimeline: draws
          .filter(
            (draw) =>
              click.inputAt !== null &&
              draw.end >= click.inputAt &&
              draw.start <= (frame?.at ?? performance.now()),
          )
          .map((draw) => ({
            start: draw.start,
            end: draw.end,
            held: draw.heldRoots.includes(click.control.frameId),
            targetPaints: draw.paints.filter((paint) => paint.root === click.control.frameId),
          })),
        ringWins,
        midFrameWins: (globalThis.__midFramePatchDrainCount ?? 0) - click.midStart,
        longTasks: longTasks.filter(
          (task) =>
            click.inputAt !== null &&
            task.start <= (frame?.at ?? performance.now()) &&
            task.end >= click.inputAt,
        ).length,
      };
      samples.push(sample);
      current = null;
      return sample;
    },
    stop() {
      rendererPrototype.drawSurface = originalDrawSurface;
      treePrototype.paintCached = originalPaintCached;
      stopBudget();
      observer.disconnect();
      document.removeEventListener("pointerup", onUp, true);
    },
  };
  return { ready: true, controls: Object.keys(controls) };
})();
