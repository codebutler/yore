// Passive Glyphs click probe: target coordinates are fixed from the visible
// 640x540 window's first row. No measureLayout()/exact layout read occurs.
// __glyphsWorkerOnly=true traces a newly opened worker window's first clicks;
// otherwise a main-thread Glyphs control is clicked in alternating pairs.
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
  const { windowFrameNode } = await import("/sdk/gui/internal/window-frame/frame-node.ts");
  const { windowBudget } = await import("/sdk/platform/window-budget.ts");
  const { onWindowPresentationResumed, windowPresentationHeld } =
    await import("/sdk/platform/window-work.ts");
  const clockFrames = globalThis.yoreFrameClock?.frames;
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
  const workerOnly = globalThis.__glyphsWorkerOnly === true;
  const specifications = workerOnly
    ? [["worker", "glyphs", 20]]
    : [
        ["worker", "glyphs", 20],
        ["main", "glyphs-main-control", 650],
      ];
  for (const [mode, id, left] of specifications) {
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
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    controls[mode] = {
      id,
      left,
      top: win.frame().top,
      win,
      grid,
      clicks: (globalThis.__glyphsClickCounts ?? {})[mode] ?? 0,
      frameId: windowFrameNode(win).id,
    };
  }
  if (!globalThis.yoreAppWorkers?.handles.has("glyphs"))
    throw new Error("Glyphs is not in its worker; set yore.apps.workerOptIn.glyphs=1 and reload");
  if (!workerOnly && globalThis.yoreAppWorkers?.handles.has("glyphs-main-control"))
    throw new Error("Glyphs main control unexpectedly has a worker");
  const longTasks = [];
  const ringWinsBefore =
    globalThis.yoreAppWorkers.handles.get("glyphs")?.stats.frameMailboxWins ?? 0;
  const frames = [];
  const previousWindowKinds = new Map();
  const stopBudget = windowBudget().subscribe((frame) => {
    frames.push({
      at: frame.at,
      desktopMs: frame.desktopMs,
      windows: frame.windows.map((row) => {
        const previous = previousWindowKinds.get(row.frameId) ?? {};
        const kinds = Object.fromEntries(
          Object.entries(row.byKind).map(([kind, value]) => [kind, value - (previous[kind] ?? 0)]),
        );
        previousWindowKinds.set(row.frameId, row.byKind);
        return {
          id: row.frameId,
          ms: row.lastFrameMs,
          kinds,
          held: windowPresentationHeld(row.frameId),
        };
      }),
    });
  });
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
    const clickCount = workerOnly
      ? (globalThis.__glyphsColdClicks ?? 50)
      : (globalThis.__glyphsPairedPairs ?? 25) * 2;
    for (let i = 0; i < clickCount; i++) {
      const arm = "baseline";
      const pumpMode = globalThis.__glyphsPumpCompare
        ? ["poll", "wait", "wait", "poll"][Math.floor(i / 2) % 4]
        : globalThis.__workerPatchPumpMode;
      if (globalThis.__glyphsPumpCompare) globalThis.__workerPatchPumpMode = pumpMode;
      const mode = workerOnly ? "worker" : ["worker", "main", "main", "worker"][i % 4];
      const control = controls[mode];
      if (globalThis.__glyphsPreActivate) {
        control.win.activate();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      // Tile zero starts selected; begin at one so the first press is a
      // visible change and every sampled click has an update to present.
      const tileIndex = 1 + (control.clicks++ % 9);
      const tile = control.grid.childNodes[tileIndex];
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
      const ringWinStart =
        globalThis.yoreAppWorkers.handles.get("glyphs")?.stats.frameMailboxWins ?? 0;
      let holdReleasedAt = null;
      const stopHold = onWindowPresentationResumed(control.frameId, () => {
        holdReleasedAt = performance.now();
      });
      const inputAt = performance.now();
      performance.mark(`glyphs-input-${i}-${arm}-${mode}`);
      const eventTimings = click(control.left + 185 + tileIndex * 36, control.top + 82);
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
      if (changedAt !== null)
        performance.mark(`glyphs-updated-${i}-${arm}-${mode}`, { startTime: changedAt });
      const trace =
        mode === "worker"
          ? traces?.findLast(
              (entry) =>
                selectedWall !== null &&
                entry.applyStart <= selectedWall &&
                selectedWall <= entry.applyEnd,
            )
          : null;
      const sample = {
        index: i,
        arm,
        pumpMode,
        mode,
        ringWins:
          (globalThis.yoreAppWorkers.handles.get("glyphs")?.stats.frameMailboxWins ?? 0) -
          ringWinStart,
        inputAt,
        changedAt,
        frameId: control.frameId,
        clickToUpdate: changedAt === null ? null : changedAt - inputAt,
        heldAtSelected: windowPresentationHeld(control.frameId),
        holdReleaseAt: null,
        clickToHoldRelease: null,
        clickToPresent: null,
        updateToPresent: null,
        dispatchMs: dispatchEnd - inputAt,
        eventTimings,
        inputToRelay: trace ? trace.relayAt - (performance.timeOrigin + inputAt) : null,
        relayToPost: trace ? trace.postedAt - trace.relayAt : null,
        postToWorker: trace ? trace.workerAt - trace.postedAt : null,
        workerToFlush: trace ? trace.flushAt - trace.workerAt : null,
        flushToReceive: trace ? trace.receivedAt - trace.flushAt : null,
        workerFlushAt: trace ? trace.flushAt - performance.timeOrigin : null,
        mainReceiveAt: trace ? trace.receivedAt - performance.timeOrigin : null,
        applyStartAt: trace ? trace.applyStart - performance.timeOrigin : null,
        applyEndAt: trace ? trace.applyEnd - performance.timeOrigin : null,
        receiveToApply: trace ? trace.applyStart - trace.receivedAt : null,
        applyToSelected: trace ? selectedWall - trace.applyStart : null,
        applyMs: trace ? trace.applyEnd - trace.applyStart : null,
        frameWindowMs: null,
        frameLayoutMs: null,
        framePaintMs: null,
        desktopPresentMs: null,
        longTasks: 0,
        maxFrameClockGapMs: null,
      };
      samples.push(sample);
      // Keep the next click from overtaking this one's presented frame. On
      // SwiftShader a software-GL flush can take hundreds of milliseconds.
      const presented = () =>
        frames.find(
          (entry) =>
            changedAt !== null &&
            entry.at >= changedAt &&
            entry.windows.some(
              (row) => row.id === control.frameId && !row.held && row.kinds.paint > 0,
            ),
        );
      const presentDeadline = performance.now() + 3000;
      while (changedAt !== null && !presented() && performance.now() < presentDeadline)
        await new Promise((resolve) => setTimeout(resolve, 8));
      const finishedFrame = presented();
      if (finishedFrame)
        performance.mark(`glyphs-present-${i}-${arm}-${mode}`, {
          startTime: finishedFrame.at,
        });
      if (clockFrames) {
        const visibleFrames = clockFrames.filter(
          (at) => at >= inputAt - 100 && at <= performance.now(),
        );
        sample.maxFrameClockGapMs = Math.max(
          0,
          ...visibleFrames.slice(1).map((at, index) => at - visibleFrames[index]),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 16));
      sample.holdReleaseAt = holdReleasedAt;
      sample.clickToHoldRelease = holdReleasedAt === null ? null : holdReleasedAt - inputAt;
      stopHold();
    }
  } finally {
    globalThis.__glyphsClickCounts = {
      worker: controls.worker.clicks,
      main: controls.main?.clicks ?? 0,
    };
    beating = false;
    longTasks.push(
      ...observer.takeRecords().map((entry) => ({
        start: entry.startTime,
        end: entry.startTime + entry.duration,
      })),
    );
    observer.disconnect();
    stopBudget();
  }
  for (const sample of samples) {
    const frame = frames.find(
      (entry) =>
        sample.changedAt !== null &&
        entry.at >= sample.changedAt &&
        entry.windows.some((row) => row.id === sample.frameId && !row.held && row.kinds.paint > 0),
    );
    const windowFrame = frame?.windows.find((row) => row.id === sample.frameId);
    sample.clickToPresent = frame ? frame.at - sample.inputAt : null;
    const windowFrames = frames.filter(
      (entry) =>
        entry.at >= sample.inputAt && entry.windows.some((row) => row.id === sample.frameId),
    );
    sample.budgetFramesToPresent = frame ? windowFrames.indexOf(frame) + 1 : null;
    const otherId = controls[sample.mode === "worker" ? "main" : "worker"]?.frameId;
    sample.otherWindowMs = frame?.windows.find((row) => row.id === otherId)?.ms ?? null;
    sample.updateToPresent = frame ? frame.at - sample.changedAt : null;
    sample.frameWindowMs = windowFrame?.ms ?? null;
    sample.frameLayoutMs = windowFrame?.kinds.layout ?? null;
    sample.framePaintMs = windowFrame?.kinds.paint ?? null;
    sample.desktopPresentMs = frame?.desktopMs ?? null;
    const end =
      frame?.at ??
      (sample.index + 1 < samples.length ? samples[sample.index + 1].inputAt : Infinity);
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
  const pairRecords = [];
  for (let i = 0; i < samples.length; i += 2) {
    const two = samples.slice(i, i + 2);
    if (
      !workerOnly &&
      two.length === 2 &&
      two[0].clickToUpdate !== null &&
      two[1].clickToUpdate !== null
    ) {
      const worker = two.find((sample) => sample.mode === "worker");
      const main = two.find((sample) => sample.mode === "main");
      const delta = worker.clickToUpdate - main.clickToUpdate;
      paired.push(delta);
      pairRecords.push({
        arm: worker.arm,
        pumpMode: worker.pumpMode,
        delta,
        presentDelta:
          worker.clickToPresent !== null && main.clickToPresent !== null
            ? worker.clickToPresent - main.clickToPresent
            : null,
        worker,
        main,
      });
    }
  }
  const byArm = Object.fromEntries(
    [...new Set(pairRecords.map((record) => `${record.arm}:${record.pumpMode}`))].map((key) => {
      const group = pairRecords.filter((record) => `${record.arm}:${record.pumpMode}` === key);
      return [
        key,
        {
          pairs: group.length,
          added: {
            p50: q(
              group.map((record) => record.delta),
              0.5,
            ),
            p95: q(
              group.map((record) => record.delta),
              0.95,
            ),
          },
          addedPresented: {
            p50: q(
              group.map((record) => record.presentDelta),
              0.5,
            ),
            p95: q(
              group.map((record) => record.presentDelta),
              0.95,
            ),
          },
          worker: {
            p50: q(
              group.map((record) => record.worker.clickToUpdate),
              0.5,
            ),
            p95: q(
              group.map((record) => record.worker.clickToUpdate),
              0.95,
            ),
          },
          main: {
            p50: q(
              group.map((record) => record.main.clickToUpdate),
              0.5,
            ),
            p95: q(
              group.map((record) => record.main.clickToUpdate),
              0.95,
            ),
          },
          flushToReceive: {
            p50: q(
              group.map((record) => record.worker.flushToReceive),
              0.5,
            ),
            p95: q(
              group.map((record) => record.worker.flushToReceive),
              0.95,
            ),
          },
          ringWins: group.reduce((n, record) => n + record.worker.ringWins, 0),
          longTaskClicks: group.reduce(
            (n, record) =>
              n + Number(record.worker.longTasks > 0) + Number(record.main.longTasks > 0),
            0,
          ),
          slowest: group
            .toSorted((a, b) => b.delta - a.delta)
            .slice(0, 5)
            .map((record) => ({
              delta: +record.delta.toFixed(2),
              worker: record.worker,
              main: record.main,
            })),
        },
      ];
    }),
  );
  const result = {
    ringWins:
      (globalThis.yoreAppWorkers.handles.get("glyphs")?.stats.frameMailboxWins ?? 0) -
      ringWinsBefore,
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
        "applyMs",
        "updateToPresent",
        "frameWindowMs",
        "frameLayoutMs",
        "framePaintMs",
        "desktopPresentMs",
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
    firstFrame: {
      worker: worker.filter((sample) => sample.budgetFramesToPresent === 1).length,
      main: main.filter((sample) => sample.budgetFramesToPresent === 1).length,
    },
    env: {
      chrome: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0],
      cores: navigator.hardwareConcurrency,
      dpr: devicePixelRatio,
      isolated: crossOriginIsolated,
      visible: document.visibilityState,
      viewport: [innerWidth, innerHeight],
      gl: (() => {
        const gl = document.createElement("canvas").getContext("webgl2");
        const extension = gl?.getExtension("WEBGL_debug_renderer_info");
        return extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null;
      })(),
    },
    perClick: samples,
    frameTicks: [...(globalThis.yoreFrameClock?.frames ?? [])],
    budgetFrames: frames.map((frame) => ({
      at: frame.at,
      desktopMs: frame.desktopMs,
      windows: frame.windows.map((row) => ({
        id: row.id,
        ms: row.ms,
        held: row.held,
        kinds: row.kinds,
      })),
    })),
    clockStalls: globalThis.yoreFrameClock?.stalls ?? [],
    byArm,
    pairDeltas: pairRecords.map((record) => ({
      arm: record.arm,
      pumpMode: record.pumpMode,
      delta: +record.delta.toFixed(3),
      presentDelta: record.presentDelta === null ? null : +record.presentDelta.toFixed(3),
    })),
  };
  globalThis.__glyphsPairedLast = result;
  return {
    pairs: result.pairs,
    misses: result.misses,
    wallMs: result.wallMs,
    mailboxWins: result.ringWins,
    firstFrame: result.firstFrame,
    otherWindowMs: {
      workerClickP50: q(
        worker.map((sample) => sample.otherWindowMs),
        0.5,
      ),
      workerClickP95: q(
        worker.map((sample) => sample.otherWindowMs),
        0.95,
      ),
      mainClickP50: q(
        main.map((sample) => sample.otherWindowMs),
        0.5,
      ),
      mainClickP95: q(
        main.map((sample) => sample.otherWindowMs),
        0.95,
      ),
    },
    byArm: Object.fromEntries(
      Object.entries(result.byArm).map(([arm, row]) => [
        arm,
        {
          pairs: row.pairs,
          added: row.added,
          addedPresented: row.addedPresented,
          worker: row.worker,
          main: row.main,
          flushToReceive: row.flushToReceive,
        },
      ]),
    ),
  };
})();
