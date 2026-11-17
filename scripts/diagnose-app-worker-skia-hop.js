// Run in a visible Skia agent-browser page in both worker and main-control
// modes. By default this observes the first frame and shadow apply after
// each tile press without changing scheduling. For a causal A/B, set
// yore.apps.debugHoldGlyphsFrame=1 before evaluation: the probe temporarily
// skips presentation until the selection answer, then restores drawSurface.
// bunx agent-browser --session <name> eval --stdin < scripts/diagnose-app-worker-skia-hop.js
// Set yore.apps.workerOptIn.glyphs=1 for worker; set yore.apps.workerApps=0
// and reload for the paired main control. Use ?user=Eric&saver=0&welcome=0&renderer=skia.
/** @import {WidgetNode} from "/sdk/gui/widget-kernel.ts" */
// agent-browser eval consumes this returned promise as the probe result.
// oxlint-disable-next-line typescript/no-floating-promises
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
  const { SkiaWidgetRenderer } = await import("/sdk/platform/renderer/skia-renderer.ts");
  const { NO_DAMAGE } = await import("/sdk/platform/renderer/output-damage.ts");
  const { ShadowTree } = await import("/sdk/gui/internal/shadow-tree.ts");
  if (!apps.appWindows("glyphs").length) await apps.openApp("glyphs");
  const win = apps.appWindows("glyphs").at(0);
  if (!win) throw new Error("Open Glyphs before this probe");
  /** @param {WidgetNode} node @param {(node:WidgetNode)=>boolean} test @returns {WidgetNode|null} */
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
  // Preserve the original method identity for restoration; the wrapper supplies its receiver.
  // oxlint-disable-next-line typescript/unbound-method
  const draw = SkiaWidgetRenderer.prototype.drawSurface;
  // The wrapper calls this method with its original ShadowTree receiver.
  // oxlint-disable-next-line typescript/unbound-method
  const apply = ShadowTree.prototype.apply;
  /** @type {Array<{kind:"draw"|"draw-skipped"|"apply",start:number,end:number,selected?:boolean,patchTypes?:string[]}>} */
  const timeline = [];
  const holdFirstFrame = localStorage.getItem("yore.apps.debugHoldGlyphsFrame") === "1";
  let waitingForSelection = false;
  /** @type {Array<{start:number,end:number,duration:number}>} */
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
  /** @type {Array<{start:number,end:number,duration:number}>} */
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
  /** @type {typeof draw} @this {SkiaWidgetRenderer} */
  const measuredDraw = function (...args) {
    const start = performance.now();
    if (holdFirstFrame && waitingForSelection) {
      timeline.push({ kind: "draw-skipped", start, end: performance.now() });
      return { drawn: false, damage: NO_DAMAGE };
    }
    try {
      return draw.apply(this, args);
    } finally {
      timeline.push({ kind: "draw", start, end: performance.now() });
    }
  };
  SkiaWidgetRenderer.prototype.drawSurface = measuredDraw;
  /** @type {typeof apply} @this {ShadowTree} */
  const measuredApply = function (batch, ...args) {
    const start = performance.now();
    try {
      apply.call(this, batch, ...args);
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
  ShadowTree.prototype.apply = measuredApply;
  /** @param {number} x @param {number} y */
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
  /** @typedef {{inputToRelay:number,relayToPost:number,postToWorker:number,workerToFlush:number,flushToReceive:number,receiveToApply:number,applyToSelected:number,selectedToApplyEnd:number,applyEndToPresent:number,inputToPresent:number}} Phase */
  /** @type {Array<{index:number,inputAt:number,selectedAt:number|null,clickToUpdate:number|null,dispatchMs:number,dispatchToApplyMs:number|null,firstDraw:number|null,preUpdateDrawMs:number,replyDrawMs:number,replyDrawCount:number,replyAfterLastDrawMs:number|null,updateApplyMs:number|null,updatePatchTypes:string[]|null,order:string[],trace:({round:number}&Partial<Phase>)|null}>} */
  const samples = [];
  const wallStart = performance.now();
  try {
    /** @type {unknown} */
    const countInput = Reflect.get(globalThis, "__glyphsProbeClicks");
    const clickCount = countInput ?? 100;
    if (typeof clickCount !== "number" || !Number.isSafeInteger(clickCount) || clickCount < 0)
      throw new Error("Probe click count must be a nonnegative integer");
    for (let i = 0; i < clickCount; i++) {
      const tile = grid.childNodes.at((i * 7) % 24);
      if (!tile) throw new Error("Glyph grid tile is absent");
      const bounds = tile.measureLayout();
      const semantics = widgetKernel(tile).state.semantics;
      const original = Object.getOwnPropertyDescriptor(semantics, "selected");
      const before = semantics.selected;
      let value = before;
      /** @type {PromiseWithResolvers<number>} */
      const { promise: answer, resolve: changed } = Promise.withResolvers();
      Object.defineProperty(semantics, "selected", {
        configurable: true,
        enumerable: true,
        get: () => value,
        /** @param {boolean | undefined} next */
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
      /** @type {Promise<null>} */
      const timeout = new Promise((resolve) => {
        setTimeout(() => {
          resolve(null);
        }, 1000);
      });
      const changedAt = await Promise.race([answer, timeout]);
      waitingForSelection = false;
      if (original && "value" in original)
        Object.defineProperty(semantics, "selected", { ...original, value });
      else if (original) Object.defineProperty(semantics, "selected", original);
      else Object.defineProperty(semantics, "selected", { value, writable: true });
      // Let the answer paint before reading the timeline. The sample's
      // selected setter ran inside ShadowTree.apply; match that exact batch.
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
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
              applyToSelected: Number(selectedWall) - trace.applyStart,
              selectedToApplyEnd: trace.applyEnd - Number(selectedWall),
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
          selected: Number(selectedWall),
          applyEnd: trace.applyEnd,
          present: performance.timeOrigin + present.end,
        };
        for (const [stage, at] of Object.entries(marks))
          performance.mark(`yore-app-worker:glyphs:${String(i)}:${stage}`, {
            startTime: at - performance.timeOrigin,
          });
      }
      samples.push({
        index: i,
        inputAt: start,
        selectedAt: changedAt,
        clickToUpdate: changedAt === null ? null : changedAt - start,
        dispatchMs: dispatched - start,
        dispatchToApplyMs: update ? update.start - dispatched : null,
        firstDraw: firstDraw ? firstDraw.start - start : null,
        preUpdateDrawMs: events
          .filter((event) => event.kind === "draw" && (!update || event.start < update.start))
          .reduce((sum, event) => sum + event.end - event.start, 0),
        // Count only the portion inside the flush-to-receipt interval. A draw
        // can begin before the worker posts its reply.
        replyDrawMs: drawsDuringReply.reduce(
          (sum, event) =>
            sum +
            Math.max(
              0,
              Math.min(performance.timeOrigin + event.end, trace?.receivedAt ?? 0) -
                Math.max(performance.timeOrigin + event.start, trace?.flushAt ?? 0),
            ),
          0,
        ),
        replyDrawCount: drawsDuringReply.length,
        replyAfterLastDrawMs:
          trace && drawsDuringReply.length
            ? trace.receivedAt -
              (performance.timeOrigin + Math.max(...drawsDuringReply.map((event) => event.end)))
            : null,
        updateApplyMs: update ? update.end - update.start : null,
        updatePatchTypes: update?.patchTypes ?? null,
        order: events.map((event) => event.kind + (event.selected ? "-selected" : "")),
        trace: trace ? { round: trace.round, ...phase } : null,
      });
    }
  } finally {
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
  /** @param {"clickToUpdate"|"dispatchMs"|"dispatchToApplyMs"|"preUpdateDrawMs"|"updateApplyMs"|"firstDraw"} key @param {number} p */
  const q = (key, p) => {
    const values = samples.map((sample) => sample[key]).filter((value) => value != null);
    values.sort((a, b) => a - b);
    return values.length ? +values[Math.max(0, Math.ceil(p * values.length) - 1)].toFixed(2) : null;
  };
  /** @type {Record<string,{p50:number,p95:number}|null>} */
  const phaseSummary = {};
  /** @type {Array<keyof Phase>} */
  const phaseKeys = [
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
  ];
  for (const key of phaseKeys) {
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
    .sort((a, b) => Number(b.clickToUpdate) - Number(a.clickToUpdate))
    .slice(0, 3)
    .map((sample) => {
      const trace = sample.trace;
      const flushAt = trace
        ? sample.inputAt +
          Number(trace.inputToRelay) +
          Number(trace.relayToPost) +
          Number(trace.postToWorker) +
          Number(trace.workerToFlush)
        : null;
      const receivedAt =
        flushAt === null || trace === null ? null : flushAt + Number(trace.flushToReceive);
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
          (task) => task.start < Number(sample.selectedAt) && task.end > sample.inputAt,
        ),
        overlappingHeartbeatGaps: heartbeatGaps.filter(
          (gap) => gap.start < Number(sample.selectedAt) && gap.end > sample.inputAt,
        ),
      };
    });
  const sampleLongTasks = samples.map((sample) => ({
    index: sample.index,
    clickToUpdate: sample.clickToUpdate,
    overlaps: longTasks.filter(
      (task) => task.start < Number(sample.selectedAt) && task.end > sample.inputAt,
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
      clickToUpdate: sample.clickToUpdate,
      flushToReceive: sample.trace?.flushToReceive ?? null,
      replyDrawMs: sample.replyDrawMs,
      replyDrawCount: sample.replyDrawCount,
      replyAfterLastDrawMs: sample.replyAfterLastDrawMs,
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
