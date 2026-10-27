// Run in a visible Skia agent-browser page in both worker and main-control
// modes. By default this observes the first frame and shadow apply after
// each tile press without changing scheduling. For a causal A/B, set
// yore.apps.debugHoldGlyphsFrame=1 before evaluation: the probe temporarily
// skips presentation until the selection answer, then restores drawSurface.
// bunx agent-browser --session <name> eval --stdin < scripts/diagnose-app-worker-skia-hop.js
// Set yore.apps.workerOptIn.glyphs=1 for worker; set yore.apps.workerApps=0
// and reload for the paired main control. Use ?user=Eric&saver=0&welcome=0&renderer=skia.
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
  const { SkiaWidgetRenderer } = await import("/sdk/platform/renderer/skia-renderer.ts");
  const { ShadowTree } = await import("/sdk/gui/internal/shadow-tree.ts");
  if (!apps.appWindows("glyphs").length) await apps.openApp("glyphs");
  const win = apps.appWindows("glyphs")[0];
  const find = (node, test) => {
    if (test(node)) return node;
    for (const child of node.childNodes) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  };
  const grid = find(win, (node) => node.childNodes.length > 100);
  if (!grid) throw new Error("Open Glyphs before this probe");
  const canvas = document.querySelector("#yore-skia-desktop");
  if (!canvas) throw new Error("The Skia canvas is not present");
  const draw = SkiaWidgetRenderer.prototype.drawSurface;
  const apply = ShadowTree.prototype.apply;
  const timeline = [];
  const frameSpans = [];
  globalThis.__workerFrameSpans = frameSpans;
  const holdFirstFrame = localStorage.getItem("yore.apps.debugHoldGlyphsFrame") === "1";
  let waitingForSelection = false;
  const longTasks = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      longTasks.push({
        start: entry.startTime,
        end: entry.startTime + entry.duration,
        duration: entry.duration,
      });
  });
  observer.observe({ entryTypes: ["longtask"] });
  let lastBeat = performance.now();
  let worstGap = 0;
  const heartbeatGaps = [];
  let beating = true;
  const heartbeat = () => {
    const now = performance.now();
    const gap = now - lastBeat;
    worstGap = Math.max(worstGap, gap);
    if (gap > 32) heartbeatGaps.push({ start: lastBeat, end: now, duration: gap });
    lastBeat = now;
    if (beating) setTimeout(heartbeat, 16);
  };
  setTimeout(heartbeat, 16);
  SkiaWidgetRenderer.prototype.drawSurface = function (...args) {
    const start = performance.now();
    if (holdFirstFrame && waitingForSelection) {
      timeline.push({ kind: "draw-skipped", start, end: performance.now() });
      return false;
    }
    try {
      return draw.apply(this, args);
    } finally {
      timeline.push({ kind: "draw", start, end: performance.now() });
    }
  };
  ShadowTree.prototype.apply = function (batch, ...args) {
    const start = performance.now();
    try {
      return apply.call(this, batch, ...args);
    } finally {
      timeline.push({
        kind: "apply",
        start,
        end: performance.now(),
        selected: batch.some((patch) => patch.type === "semantics" && "selected" in patch.changes),
        patchTypes: batch.map((patch) => patch.type),
      });
    }
  };
  const click = (x, y) => {
    for (const type of ["pointermove", "pointerdown", "pointerup"])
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
  };
  const samples = [];
  const wallStart = performance.now();
  const interleaveTransport =
    globalThis.__glyphsProbeInterleaveTransport ??
    (globalThis.__glyphsProbeInterleaveRing === true ? "sab" : null);
  try {
    const clickCount = globalThis.__glyphsProbeClicks ?? 100;
    for (let i = 0; i < clickCount; i++) {
      const variant = interleaveTransport
        ? (["normal", interleaveTransport, interleaveTransport, "normal"][i % 4])
        : null;
      if (variant) globalThis.__workerPatchRingSample = variant;
      const tile = grid.childNodes[(i * 7) % 24];
      const bounds = tile.measureLayout();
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
          if (next !== before) {
            waitingForSelection = false;
            changed(performance.now());
          }
        },
      });
      const first = timeline.length;
      const start = performance.now();
      const traceStart =
        globalThis.yoreAppWorkers?.handles.get("glyphs")?.stats.inputTraces.length ?? 0;
      waitingForSelection = true;
      click((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2);
      const dispatched = performance.now();
      const changedAt = await Promise.race([
        answer,
        new Promise((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      waitingForSelection = false;
      if (original && "value" in original)
        Object.defineProperty(semantics, "selected", { ...original, value });
      else if (original) Object.defineProperty(semantics, "selected", original);
      else Object.defineProperty(semantics, "selected", { value, writable: true });
      // Let the answer paint before reading the timeline. The sample's
      // selected setter ran inside ShadowTree.apply; match that exact batch.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const events = timeline.slice(first);
      const update = events.find((event) => event.kind === "apply" && event.selected);
      const firstDraw = events.find((event) => event.kind === "draw");
      const selectedWall = changedAt === null ? null : performance.timeOrigin + changedAt;
      const trace = globalThis.yoreAppWorkers?.handles
        .get("glyphs")
        ?.stats.inputTraces.slice(traceStart)
        .find(
          (entry) =>
            selectedWall !== null &&
            entry.applyStart <= selectedWall &&
            selectedWall <= entry.applyEnd,
        );
      const drawsDuringReply = trace
        ? events.filter(
            (event) =>
              event.kind === "draw" &&
              performance.timeOrigin + event.start < trace.receivedAt &&
              performance.timeOrigin + event.end > trace.flushAt,
          )
        : [];
      const framesDuringReply = trace
        ? frameSpans.filter(
            (frame) =>
              performance.timeOrigin + frame.start < trace.receivedAt &&
              performance.timeOrigin + frame.end > trace.flushAt,
          )
        : [];
      const present = trace
        ? events.find(
            (event) =>
              event.kind === "draw" && performance.timeOrigin + event.end >= trace.applyEnd,
          )
        : null;
      const phase =
        trace && present
          ? {
              inputToRelay: trace.relayAt - (performance.timeOrigin + start),
              relayToPost: trace.postedAt - trace.relayAt,
              postToWorker: trace.workerAt - trace.postedAt,
              workerToFlush: trace.flushAt - trace.workerAt,
              flushToReceive: trace.receivedAt - trace.flushAt,
              receiveToApply: trace.applyStart - trace.receivedAt,
              applyToSelected: selectedWall - trace.applyStart,
              selectedToApplyEnd: trace.applyEnd - selectedWall,
              applyEndToPresent: performance.timeOrigin + present.end - trace.applyEnd,
              inputToPresent:
                performance.timeOrigin + present.end - (performance.timeOrigin + start),
            }
          : null;
      if (trace && present) {
        const marks = {
          input: performance.timeOrigin + start,
          relay: trace.relayAt,
          post: trace.postedAt,
          worker: trace.workerAt,
          flush: trace.flushAt,
          receive: trace.receivedAt,
          applyStart: trace.applyStart,
          selected: selectedWall,
          applyEnd: trace.applyEnd,
          present: performance.timeOrigin + present.end,
        };
        for (const [stage, at] of Object.entries(marks))
          performance.mark(`yore-app-worker:glyphs:${i}:${stage}`, {
            startTime: at - performance.timeOrigin,
          });
      }
      samples.push({
        index: i,
        variant,
        inputAt: start,
        selectedAt: changedAt,
        clickToUpdate: changedAt === null ? null : changedAt - start,
        dispatchMs: dispatched - start,
        dispatchToApplyMs: update ? update.start - dispatched : null,
        firstDraw: firstDraw ? firstDraw.start - start : null,
        preUpdateDrawMs: events
          .filter((event) => event.kind === "draw" && (!update || event.start < update.start))
          .reduce((sum, event) => sum + event.end - event.start, 0),
        replyDrawMs: drawsDuringReply.reduce((sum, event) => sum + event.end - event.start, 0),
        replyDrawCount: drawsDuringReply.length,
        replyFrameCount: framesDuringReply.length,
        replyFrameMs: framesDuringReply.reduce((sum, frame) => sum + frame.end - frame.start, 0),
        replyPresentMs: framesDuringReply.reduce((sum, frame) => sum + frame.presentMs, 0),
        replyPostDrawMs: framesDuringReply.reduce((sum, frame) => sum + frame.postDrawMs, 0),
        replyAfterLastFrameMs: framesDuringReply.length
          ? trace.receivedAt - (performance.timeOrigin + framesDuringReply.at(-1).end)
          : null,
        replyAfterLastDrawMs: drawsDuringReply.length
          ? trace.receivedAt - (performance.timeOrigin + drawsDuringReply.at(-1).end)
          : null,
        updateApplyMs: update ? update.end - update.start : null,
        updatePatchTypes: update?.patchTypes ?? null,
        order: events.map((event) => event.kind + (event.selected ? "-selected" : "")),
        trace: trace ? { round: trace.round, ...phase } : null,
      });
    }
  } finally {
    delete globalThis.__workerPatchRingSample;
    delete globalThis.__workerFrameSpans;
    beating = false;
    longTasks.push(
      ...observer.takeRecords().map((entry) => ({
        start: entry.startTime,
        end: entry.startTime + entry.duration,
        duration: entry.duration,
      })),
    );
    observer.disconnect();
    SkiaWidgetRenderer.prototype.drawSurface = draw;
    ShadowTree.prototype.apply = apply;
  }
  const q = (key, p) => {
    const values = samples.map((sample) => sample[key]).filter((value) => value != null);
    values.sort((a, b) => a - b);
    return values.length ? +values[Math.max(0, Math.ceil(p * values.length) - 1)].toFixed(2) : null;
  };
  const phaseSummary = {};
  for (const key of [
    "inputToRelay",
    "relayToPost",
    "postToWorker",
    "workerToFlush",
    "flushToReceive",
    "receiveToApply",
    "applyToSelected",
    "selectedToApplyEnd",
    "applyEndToPresent",
    "inputToPresent",
  ]) {
    const values = samples
      .map((sample) => sample.trace?.[key])
      .filter((value) => value != null)
      .sort((a, b) => a - b);
    phaseSummary[key] = values.length
      ? {
          p50: +values[Math.max(0, Math.ceil(values.length * 0.5) - 1)].toFixed(2),
          p95: +values[Math.max(0, Math.ceil(values.length * 0.95) - 1)].toFixed(2),
        }
      : null;
  }
  const slowest = samples
    .slice()
    .filter((sample) => sample.clickToUpdate !== null)
    .sort((a, b) => b.clickToUpdate - a.clickToUpdate)
    .slice(0, 3)
    .map((sample) => {
      const trace = sample.trace;
      const flushAt = trace
        ? sample.inputAt +
          trace.inputToRelay +
          trace.relayToPost +
          trace.postToWorker +
          trace.workerToFlush
        : null;
      const receivedAt = flushAt === null ? null : flushAt + trace.flushToReceive;
      return {
        ...sample,
        // Draw intervals inside the flush-to-receipt wait distinguish frame
        // work from a queued worker message with no JS frame in its way.
        drawsDuringReply:
          flushAt === null || receivedAt === null
            ? []
            : timeline
                .filter(
                  (event) =>
                    event.kind === "draw" && event.start < receivedAt && event.end > flushAt,
                )
                .map((event) => ({
                  startAfterFlush: event.start - flushAt,
                  duration: event.end - event.start,
                })),
        overlappingLongTasks: longTasks.filter(
          (task) => task.start < sample.selectedAt && task.end > sample.inputAt,
        ),
        overlappingHeartbeatGaps: heartbeatGaps.filter(
          (gap) => gap.start < sample.selectedAt && gap.end > sample.inputAt,
        ),
      };
    });
  const sampleLongTasks = samples.map((sample) => ({
    index: sample.index,
    clickToUpdate: sample.clickToUpdate,
    overlaps: longTasks.filter(
      (task) => task.start < sample.selectedAt && task.end > sample.inputAt,
    ).length,
  }));
  return {
    samples: samples.length,
    mode: globalThis.yoreAppWorkers?.handles.get("glyphs") ? "worker" : "main",
    holdFirstFrame,
    wallMs: +(performance.now() - wallStart).toFixed(1),
    worstHeartbeatGapMs: +worstGap.toFixed(1),
    longTasks: longTasks.length,
    longestTaskMs: longTasks.length
      ? +Math.max(...longTasks.map((task) => task.duration)).toFixed(1)
      : 0,
    clickP50: q("clickToUpdate", 0.5),
    clickP95: q("clickToUpdate", 0.95),
    clickMax: +Math.max(...samples.map((sample) => sample.clickToUpdate ?? 0)).toFixed(2),
    dispatchP50: q("dispatchMs", 0.5),
    dispatchToApplyP50: q("dispatchToApplyMs", 0.5),
    preUpdateDrawP50: q("preUpdateDrawMs", 0.5),
    preUpdateDrawP95: q("preUpdateDrawMs", 0.95),
    updateApplyP50: q("updateApplyMs", 0.5),
    updateApplyP95: q("updateApplyMs", 0.95),
    firstDrawP50: q("firstDraw", 0.5),
    firstFive: samples.slice(0, 5),
    slowest,
    sampleLongTasks,
    perClick: samples.map((sample) => ({
      index: sample.index,
      variant: sample.variant,
      clickToUpdate: sample.clickToUpdate,
      flushToReceive: sample.trace?.flushToReceive ?? null,
      replyDrawMs: sample.replyDrawMs,
      replyDrawCount: sample.replyDrawCount,
      replyAfterLastDrawMs: sample.replyAfterLastDrawMs,
      replyFrameCount: sample.replyFrameCount,
      replyFrameMs: sample.replyFrameMs,
      replyPresentMs: sample.replyPresentMs,
      replyPostDrawMs: sample.replyPostDrawMs,
      replyAfterLastFrameMs: sample.replyAfterLastFrameMs,
      updatePatchTypes: sample.updatePatchTypes,
    })),
    traced: samples.filter((sample) => sample.trace).length,
    phaseSummary,
    env: {
      cores: navigator.hardwareConcurrency,
      dpr: devicePixelRatio,
      chrome: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0],
      isolated: crossOriginIsolated,
    },
    worker: globalThis.yoreAppWorkers?.dump().find((row) => row.app === "glyphs") ?? null,
  };
})();
