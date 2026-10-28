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
  const specifications = [
    ["control", "glyphs-mailbox-control", 20],
    ["candidate", "glyphs-mailbox-candidate", 660],
    ["main", "glyphs-main-control", 1300],
  ];
  for (const [mode, id, left] of specifications) {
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
    if (!win || !grid || grid.childNodes.length < 24)
      throw new Error(`${id} failed to populate its grid`);
    win.setGeometry({ left, top: 60 });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    controls[mode] = {
      id,
      left: win.frame().left,
      top: win.frame().top,
      win,
      grid,
      clicks: (globalThis.__glyphsClickCounts ?? {})[mode] ?? 0,
      frameId: windowFrameNode(win).id,
    };
  }
  for (const mode of ["control", "candidate"])
    if (!globalThis.yoreAppWorkers?.handles.has(`glyphs-mailbox-${mode}`))
      throw new Error(`${mode} was not launched in a worker`);
  if (globalThis.yoreAppWorkers?.handles.has("glyphs-main-control"))
    throw new Error("Main control unexpectedly has a worker");
  const longTasks = [];
  const frames = [];
  const previousWindowKinds = new Map();
  const stopBudget = windowBudget().subscribe((frame) => {
    frames.push({
      at: frame.at,
      desktopMs: frame.desktopMs,
      totalMs: frame.chargedMs + frame.desktopMs,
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
  const click = (x, y, beforeRelease) => {
    const timings = [];
    for (const type of ["pointermove", "pointerdown", "pointerup"]) {
      if (type === "pointerup") beforeRelease();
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
    const clickCount = (globalThis.__glyphsPairedPairs ?? 100) * 3;
    for (let i = 0; i < clickCount; i++) {
      const arm = "baseline";
      const pumpMode = globalThis.__glyphsPumpCompare
        ? ["poll", "wait", "wait", "poll"][Math.floor(i / 2) % 4]
        : globalThis.__workerPatchPumpMode;
      if (globalThis.__glyphsPumpCompare) globalThis.__workerPatchPumpMode = pumpMode;
      const order = [
        ["control", "candidate", "main"],
        ["main", "candidate", "control"],
        ["candidate", "main", "control"],
        ["control", "main", "candidate"],
        ["main", "control", "candidate"],
        ["candidate", "control", "main"],
      ];
      const mode = order[Math.floor(i / 3) % order.length][i % 3];
      globalThis.__midFramePatchDrain =
        globalThis.__midFrameCompare === true && mode === "candidate";
      const budgetOverride = globalThis.__glyphsBudgetCompare
        ? Math.floor(Math.floor(i / 3) / 6) % 2 === 1
        : localStorage.getItem("yore.apps.frameBudgetOverride") === "1";
      if (mode === "candidate")
        localStorage.setItem("yore.apps.frameBudgetOverride", budgetOverride ? "1" : "0");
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
      const traces = globalThis.yoreAppWorkers.handles.get(`glyphs-mailbox-${mode}`)?.stats
        .inputTraces;
      const ringWinStart =
        globalThis.yoreAppWorkers.handles.get(`glyphs-mailbox-${mode}`)?.stats.frameMailboxWins ??
        0;
      const midFrameStart = globalThis.__midFramePatchDrainCount ?? 0;
      let holdReleasedAt = null;
      const stopHold = onWindowPresentationResumed(control.frameId, () => {
        holdReleasedAt = performance.now();
      });
      // A click handler runs on release. The synthetic move/down are setup
      // work, not input-to-handler scheduling time; a real user can hold the
      // button for an arbitrary duration between them and the release.
      let inputAt = 0;
      const eventTimings = click(control.left + 185 + tileIndex * 36, control.top + 82, () => {
        inputAt = performance.now();
        performance.mark(`glyphs-input-${i}-${arm}-${mode}`);
      });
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
        mode !== "main"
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
        budgetOverride,
        round: trace?.round ?? null,
        trace: trace ?? null,
        ringWins:
          (globalThis.yoreAppWorkers.handles.get(`glyphs-mailbox-${mode}`)?.stats
            .frameMailboxWins ?? 0) - ringWinStart,
        midFrameWins: (globalThis.__midFramePatchDrainCount ?? 0) - midFrameStart,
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
        frameTotalMs: null,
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
    globalThis.__glyphsClickCounts = Object.fromEntries(
      Object.entries(controls).map(([mode, control]) => [mode, control.clicks]),
    );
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
    if (sample.trace) {
      const completed = globalThis.yoreAppWorkers.handles
        .get(`glyphs-mailbox-${sample.mode}`)
        ?.stats.inputTraces.findLast((entry) => entry.round === sample.round);
      if (completed) sample.trace = completed;
    }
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
    sample.firstFrames = windowFrames.slice(0, 3).map((entry) => ({
      at: entry.at,
      totalMs: entry.totalMs,
      desktopMs: entry.desktopMs,
      target: entry.windows.find((row) => row.id === sample.frameId),
    }));
    sample.drainDecisions = (globalThis.__workerDrainTrace ?? []).filter(
      (entry) =>
        entry.treeId === sample.frameId &&
        entry.at >= sample.inputAt &&
        entry.at <= (frame?.at ?? sample.inputAt + 1000),
    );
    sample.otherWindowMs =
      frame?.windows
        .filter((row) => row.id !== sample.frameId)
        .reduce((sum, row) => sum + row.ms, 0) ?? null;
    sample.updateToPresent = frame ? frame.at - sample.changedAt : null;
    sample.frameWindowMs = windowFrame?.ms ?? null;
    sample.frameTotalMs = frame?.totalMs ?? null;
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
  const byMode = Object.fromEntries(
    ["control", "candidate", "main"].map((mode) => {
      const rows = samples.filter((sample) => sample.mode === mode);
      return [
        mode,
        {
          clickToPresent: {
            p50: q(
              rows.map((row) => row.clickToPresent),
              0.5,
            ),
            p95: q(
              rows.map((row) => row.clickToPresent),
              0.95,
            ),
          },
          firstFrame: rows.filter((row) => row.budgetFramesToPresent === 1).length,
          wins: rows.reduce((sum, row) => sum + row.ringWins, 0),
          frameWindowMs: {
            p50: q(
              rows.map((row) => row.frameWindowMs),
              0.5,
            ),
            p95: q(
              rows.map((row) => row.frameWindowMs),
              0.95,
            ),
          },
          frameTotalMs: {
            p50: q(
              rows.map((row) => row.frameTotalMs),
              0.5,
            ),
            p95: q(
              rows.map((row) => row.frameTotalMs),
              0.95,
            ),
          },
          otherWindowMs: {
            p50: q(
              rows.map((row) => row.otherWindowMs),
              0.5,
            ),
            p95: q(
              rows.map((row) => row.otherWindowMs),
              0.95,
            ),
          },
        },
      ];
    }),
  );
  const triplets = [];
  for (let i = 0; i < samples.length; i += 3) {
    const rows = Object.fromEntries(samples.slice(i, i + 3).map((row) => [row.mode, row]));
    if (!rows.control || !rows.candidate || !rows.main) continue;
    triplets.push({
      candidateVsControl: rows.candidate.clickToPresent - rows.control.clickToPresent,
      candidateVsMain: rows.candidate.clickToPresent - rows.main.clickToPresent,
      controlVsMain: rows.control.clickToPresent - rows.main.clickToPresent,
    });
  }
  const env = {
    chrome: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0],
    dpr: devicePixelRatio,
    isolated: crossOriginIsolated,
    viewport: [innerWidth, innerHeight],
    gl: (() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const extension = gl?.getExtension("WEBGL_debug_renderer_info");
      return extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null;
    })(),
  };
  const result = {
    env,
    pairs: triplets.length,
    byMode,
    paired: Object.fromEntries(
      ["candidateVsControl", "candidateVsMain", "controlVsMain"].map((key) => [
        key,
        {
          p50: q(
            triplets.map((row) => row[key]),
            0.5,
          ),
          p95: q(
            triplets.map((row) => row[key]),
            0.95,
          ),
        },
      ]),
    ),
    longTasks: longTasks.length,
    perClick: samples,
    triplets,
    wallMs: +(performance.now() - started).toFixed(1),
  };
  globalThis.__glyphsMailboxInterleavedLast = result;
  return {
    env,
    pairs: result.pairs,
    byMode,
    paired: result.paired,
    longTasks: result.longTasks,
    wallMs: result.wallMs,
  };
})();
