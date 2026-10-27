// Experiment-only same-page Glyphs worker/main click probe. Tile coordinates
// are read once during setup so exact measureLayout() cannot force a full
// layout-worker fallback in the middle of every click. Requires the
// temporary glyphs-main-control entry in shell/app-table.ts. Run in a visible
// Skia agent-browser page after opting Glyphs into its worker and reloading.
// Four 25-pair batches make a 100-pair ABBA run; set __glyphsPairedPairs=25.
// bunx agent-browser --session <name> eval --stdin < scripts/diagnose-glyphs-paired.js
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
  const { windowFrameNode } = await import("/sdk/gui/internal/window-frame/frame-node.ts");
  globalThis.__glyphsFrameProbe = [];
  globalThis.__glyphsLayoutProbe = [];
  const canvas = document.querySelector("#yore-skia-desktop");
  if (!canvas) throw new Error("Skia desktop canvas missing");
  const find = (node, test) => {
    if (test(node)) return node;
    for (const child of node.childNodes) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  };
  const controls = {};
  for (const [mode, id, left] of [
    ["worker", "glyphs", 20],
    ["main", "glyphs-main-control", 650],
  ]) {
    if (!apps.appWindows(id).length) await apps.openApp(id);
    let win;
    let grid;
    for (let attempt = 0; attempt < 200; attempt++) {
      win = apps.appWindows(id)[0];
      grid = win && find(win, (node) => node.childNodes.length > 100);
      if (grid?.childNodes.length >= 24) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!win || !grid || grid.childNodes.length < 24)
      throw new Error(`${id} failed to populate its grid`);
    win.setGeometry({ left, top: 60 });
    controls[mode] = { id, win, grid, root: windowFrameNode(win).id, clicks: 0 };
  }
  if (!globalThis.yoreAppWorkers?.handles.has("glyphs"))
    throw new Error("Glyphs is not in its worker; set yore.apps.workerOptIn.glyphs=1 and reload");
  if (globalThis.yoreAppWorkers?.handles.has("glyphs-main-control"))
    throw new Error("Glyphs main control unexpectedly has a worker");
  for (const control of Object.values(controls)) {
    control.positions = Array.from(control.grid.childNodes)
      .slice(0, 24)
      .map((tile) => {
        const bounds = tile.measureLayout();
        return { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 };
      });
  }
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const longTasks = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      longTasks.push({ start: entry.startTime, end: entry.startTime + entry.duration });
  });
  observer.observe({ entryTypes: ["longtask"] });
  let heartbeatAt = performance.now();
  let worstGap = 0;
  let beating = true;
  const beat = () => {
    const now = performance.now();
    worstGap = Math.max(worstGap, now - heartbeatAt);
    heartbeatAt = now;
    if (beating) setTimeout(beat, 16);
  };
  setTimeout(beat, 16);
  const click = (x, y) => {
    const timings = [];
    for (const type of ["pointermove", "pointerdown", "pointerup"]) {
      const start = performance.now();
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: x,
          clientY: y,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
        }),
      );
      timings.push({ type, ms: performance.now() - start });
    }
    return timings;
  };
  const samples = [];
  const started = performance.now();
  try {
    for (let i = 0; i < (globalThis.__glyphsPairedPairs ?? 25) * 2; i++) {
      const mode = ["worker", "main", "main", "worker"][i % 4];
      const control = controls[mode];
      if (globalThis.__glyphsPreActivate) {
        control.win.activate();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      const tileIndex = (control.clicks++ * 7) % 24;
      const tile = control.grid.childNodes[tileIndex];
      const { x, y } = control.positions[tileIndex];
      const semantics = widgetKernel(tile).state.semantics;
      const original = Object.getOwnPropertyDescriptor(semantics, "selected");
      const before = semantics.selected;
      let value = before;
      let changed;
      const answer = new Promise((resolve) => (changed = resolve));
      Object.defineProperty(semantics, "selected", {
        configurable: true,
        enumerable: true,
        get: () => value,
        set(next) {
          value = next;
          if (next !== before) changed(performance.now());
        },
      });
      const traces = globalThis.yoreAppWorkers.handles.get("glyphs")?.stats.inputTraces;
      const traceStart = traces?.length ?? 0;
      const frames = globalThis.__glyphsFrameProbe;
      const layouts = globalThis.__glyphsLayoutProbe;
      const priorPicture =
        frames
          .slice()
          .reverse()
          .map((frame) => frame.roots.find((root) => root.id === control.root)?.picture)
          .find((revision) => revision !== undefined) ?? -1;
      const inputAt = performance.now();
      const eventTimings = click(x, y);
      const dispatchEnd = performance.now();
      const changedAt = await Promise.race([
        answer,
        new Promise((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      if (original && "value" in original)
        Object.defineProperty(semantics, "selected", { ...original, value });
      else if (original) Object.defineProperty(semantics, "selected", original);
      else Object.defineProperty(semantics, "selected", { value, writable: true });
      const selectedWall = changedAt === null ? null : performance.timeOrigin + changedAt;
      const trace =
        mode === "worker"
          ? traces
              ?.slice(traceStart)
              .find(
                (entry) =>
                  selectedWall !== null &&
                  entry.applyStart <= selectedWall &&
                  selectedWall <= entry.applyEnd,
              )
          : null;
      const inputWall = performance.timeOrigin + inputAt;
      let frame = null;
      const presentationDeadline = performance.now() + 500;
      while (!frame && performance.now() < presentationDeadline) {
        frame = frames.find(
          (entry) =>
            entry.presented >= inputWall &&
            entry.roots.some(
              (root) => root.id === control.root && root.picture > priorPicture && !root.held,
            ),
        );
        if (!frame) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const layout = layouts.find(
        (entry) =>
          entry.root === control.root &&
          entry.at >= inputWall &&
          entry.at <= (frame?.presented ?? Infinity) &&
          entry.scene > priorPicture,
      );
      samples.push({
        index: i,
        mode,
        inputAt,
        clickToUpdate: changedAt === null ? null : changedAt - inputAt,
        dispatchMs: dispatchEnd - inputAt,
        eventTimings,
        inputToRelay: trace ? trace.relayAt - (performance.timeOrigin + inputAt) : null,
        relayToPost: trace ? trace.postedAt - trace.relayAt : null,
        postToWorker: trace ? trace.workerAt - trace.postedAt : null,
        workerToFlush: trace ? trace.flushAt - trace.workerAt : null,
        flushToReceive: trace ? trace.receivedAt - trace.flushAt : null,
        receiveToApply: trace ? trace.applyStart - trace.receivedAt : null,
        applyToSelected: trace ? selectedWall - trace.applyStart : null,
        applyToLayout: trace && layout ? layout.at - trace.applyEnd : null,
        layoutToPresent: layout && frame ? frame.presented - layout.at : null,
        applyToPresent: trace && frame ? frame.presented - trace.applyEnd : null,
        inputToPresent: frame ? frame.presented - inputWall : null,
        drawToPresent: frame ? frame.presented - frame.start : null,
        layoutReadyAtPresent:
          frame?.roots.find((root) => root.id === control.root)?.layoutReady ?? null,
        pictureBefore: priorPicture,
        pictureAtPresent:
          frame?.roots.find((root) => root.id === control.root)?.picture ?? null,
        longTasks: 0,
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  } finally {
    beating = false;
    longTasks.push(
      ...observer.takeRecords().map((entry) => ({
        start: entry.startTime,
        end: entry.startTime + entry.duration,
      })),
    );
    observer.disconnect();
  }
  for (const sample of samples) {
    const end = sample.index + 1 < samples.length ? samples[sample.index + 1].inputAt : Infinity;
    sample.longTasks = longTasks.filter(
      (task) => task.start < end && task.end > sample.inputAt,
    ).length;
  }
  const q = (values, p) => {
    const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
    return sorted.length ? +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2) : null;
  };
  const worker = samples.filter((sample) => sample.mode === "worker");
  const main = samples.filter((sample) => sample.mode === "main");
  const paired = [];
  for (let i = 0; i < samples.length; i += 2) {
    const two = samples.slice(i, i + 2);
    if (two.length === 2 && two[0].clickToUpdate !== null && two[1].clickToUpdate !== null)
      paired.push(
        two.find((sample) => sample.mode === "worker").clickToUpdate -
          two.find((sample) => sample.mode === "main").clickToUpdate,
      );
  }
  return {
    pairs: paired.length,
    samples: samples.length,
    misses: samples.filter((sample) => sample.clickToUpdate === null).length,
    wallMs: +(performance.now() - started).toFixed(1),
    longestTaskMs:
      q(
        longTasks.map((task) => task.end - task.start),
        1,
      ) ?? 0,
    longTasks: longTasks.length,
    worstHeartbeatGapMs: +worstGap.toFixed(1),
    worker: {
      p50: q(
        worker.map((sample) => sample.clickToUpdate),
        0.5,
      ),
      p95: q(
        worker.map((sample) => sample.clickToUpdate),
        0.95,
      ),
    },
    main: {
      p50: q(
        main.map((sample) => sample.clickToUpdate),
        0.5,
      ),
      p95: q(
        main.map((sample) => sample.clickToUpdate),
        0.95,
      ),
    },
    added: { p50: q(paired, 0.5), p95: q(paired, 0.95) },
    phases: Object.fromEntries(
      [
        "dispatchMs",
        "inputToRelay",
        "relayToPost",
        "postToWorker",
        "workerToFlush",
        "flushToReceive",
        "receiveToApply",
        "applyToSelected",
        "applyToLayout",
        "layoutToPresent",
        "applyToPresent",
        "inputToPresent",
        "drawToPresent",
      ].map((key) => [
        key,
        {
          workerP50: q(
            worker.map((sample) => sample[key]),
            0.5,
          ),
          workerP95: q(
            worker.map((sample) => sample[key]),
            0.95,
          ),
          mainP50: q(
            main.map((sample) => sample[key]),
            0.5,
          ),
          mainP95: q(
            main.map((sample) => sample[key]),
            0.95,
          ),
        },
      ]),
    ),
    env: {
      chrome: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0],
      cores: navigator.hardwareConcurrency,
      dpr: devicePixelRatio,
      isolated: crossOriginIsolated,
      visible: document.visibilityState,
      viewport: [innerWidth, innerHeight],
      gl: (() => {
        const gl = canvas.getContext("webgl2");
        const extension = gl?.getExtension("WEBGL_debug_renderer_info");
        return extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null;
      })(),
    },
    perClick: samples,
  };
})();
