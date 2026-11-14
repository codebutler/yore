// Run in a visible agent-browser page with:
// bunx agent-browser --session <session> eval --stdin < scripts/measure-app-worker-tips.js
// Reload after setting localStorage["yore.apps.workerApps"] to "0" for the
// main-thread control, or "1" for the worker. Use ?user=Eric&saver=0&welcome=0
// and optionally &renderer=skia. Record host load beside each result.
/** @import {WidgetNode} from "/sdk/gui/widget-kernel.ts" */
// agent-browser eval consumes this promise as the completed measurement.
// oxlint-disable-next-line typescript/no-floating-promises
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
  if (!apps.appWindows("tips").length) {
    await apps.openApp("tips");
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  const win = apps.appWindows("tips").at(0);
  if (!win) throw new Error("Tips window is absent");
  /** @param {WidgetNode} node @param {(node:WidgetNode)=>boolean} test @returns {WidgetNode|null} */
  const find = (node, test) => {
    if (test(node)) return node;
    for (const child of node.childNodes) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  };
  const tip = find(
    win,
    (node) => node.kind === "text" && (widgetKernel(node).state.content.text ?? "").length > 40,
  );
  const button = find(
    win,
    (node) => node.kind === "button" && widgetKernel(node).state.content.text === "Next Tip",
  );
  if (!tip || !button) throw new Error("Tips is not ready for measurement");
  const bounds = button.measureLayout();
  const x = (bounds.left + bounds.right) / 2;
  const y = (bounds.top + bounds.bottom) / 2;
  const canvas = document.querySelector("#yore-skia-desktop");
  const domTarget = () => {
    let element = document.elementFromPoint(x, y);
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === element) break;
      element = inner;
    }
    return element;
  };
  const target = canvas ?? domTarget();
  if (!target) throw new Error("No input target at the Next Tip button");
  /** @param {string} type */
  const fire = (type) =>
    target.dispatchEvent(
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
  const click = () => {
    fire("pointermove");
    fire("pointerdown");
    fire("pointerup");
    if (!canvas)
      target.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: x,
          clientY: y,
        }),
      );
  };

  // Timer polling biases the asynchronous worker sample: Chrome clamps nested
  // setTimeout(0) calls to several milliseconds, while the main control sees
  // the state change synchronously. An accessor records the exact mutation.
  const content = widgetKernel(tip).state.content;
  const original = Object.getOwnPropertyDescriptor(content, "text");
  let text = content.text;
  /** @type {((time:number)=>void)|null} */
  let changed = null;
  Object.defineProperty(content, "text", {
    configurable: true,
    enumerable: true,
    get: () => text,
    /** @param {string|undefined} value */
    set(value) {
      const before = text;
      text = value;
      if (value !== before) changed?.(performance.now());
    },
  });
  /** @type {number[]} */
  const tasks = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) tasks.push(entry.duration);
  });
  observer.observe({ entryTypes: ["longtask"] });
  let lastFrame = performance.now();
  let worstGap = 0;
  let ticking = true;
  const tick = () => {
    const now = performance.now();
    worstGap = Math.max(worstGap, now - lastFrame);
    lastFrame = now;
    if (ticking) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  /** @type {Array<{dispatch:number,update:number,paint:number}|null>} */
  const samples = [];
  const start = performance.now();
  try {
    for (let i = 0; i < 40; i++) {
      /** @type {Promise<number>} */
      const update = new Promise((resolve) => {
        changed = resolve;
      });
      const clickAt = performance.now();
      click();
      const dispatch = performance.now() - clickAt;
      /** @type {Promise<null>} */
      const timeout = new Promise((resolve) => {
        setTimeout(() => {
          resolve(null);
        }, 1000);
      });
      const changedAt = await Promise.race([update, timeout]);
      changed = null;
      if (changedAt === null) {
        samples.push(null);
        continue;
      }
      /** @type {Promise<number>} */
      const paint = new Promise((resolve) => {
        requestAnimationFrame(() => {
          resolve(performance.now());
        });
      });
      const paintedAt = await paint;
      samples.push({
        dispatch,
        update: changedAt - clickAt,
        paint: paintedAt - clickAt,
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  } finally {
    ticking = false;
    tasks.push(...observer.takeRecords().map((entry) => entry.duration));
    observer.disconnect();
    if (original && "value" in original)
      Object.defineProperty(content, "text", { ...original, value: text });
    else if (original) Object.defineProperty(content, "text", original);
    else Object.defineProperty(content, "text", { value: text, writable: true, enumerable: true });
  }
  const valid = samples.filter((sample) => sample !== null);
  /** @param {readonly number[]} values @param {number} fraction */
  const quantile = (values, fraction) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return +sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))].toFixed(2);
  };
  /** @param {"dispatch"|"update"|"paint"} key */
  const stats = (key) => ({
    p50: quantile(
      valid.map((sample) => sample[key]),
      0.5,
    ),
    p95: quantile(
      valid.map((sample) => sample[key]),
      0.95,
    ),
  });
  const worker = globalThis.yoreAppWorkers?.dump().find((row) => row.app === "tips") ?? null;
  return JSON.stringify({
    mode: localStorage.getItem("yore.apps.workerApps") === "0" ? "main" : "worker",
    renderer: canvas ? "skia" : "dom",
    samples: samples.length,
    missed: samples.length - valid.length,
    wallMs: +(performance.now() - start).toFixed(1),
    dispatchMs: stats("dispatch"),
    clickToUpdateMs: stats("update"),
    clickToPaintMs: stats("paint"),
    worstFrameGapMs: +worstGap.toFixed(1),
    longTasks: tasks.length,
    longestTaskMs: tasks.length ? +Math.max(...tasks).toFixed(1) : 0,
    worker: worker && {
      eventHopP50Ms: worker.eventHopMedianMs,
      eventHopP95Ms: worker.eventHopP95Ms,
      replyHopP50Ms: worker.hopMedianMs,
      replyHopP95Ms: worker.hopP95Ms,
      queueWaitP50Ms: worker.queueWaitMedianMs,
      queueWaitP95Ms: worker.queueWaitP95Ms,
      worstApplyMs: worker.worstApplyMs,
    },
    env: {
      cores: navigator.hardwareConcurrency,
      dpr: devicePixelRatio,
      chrome: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0],
      isolated: crossOriginIsolated,
    },
  });
})();
