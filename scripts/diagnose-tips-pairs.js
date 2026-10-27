// Temporary same-page worker/main Tips A/B for #2013. The main-control alias
// is defined by the experiment-only apps/tips/probe-main.ts.
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
  const find = (node, test) => {
    if (test(node)) return node;
    for (const child of node.childNodes) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  };
  const controls = {};
  for (const [name, id, left] of [
    ["worker", "tips", 50],
    ["main", "tips-main-control", 600],
  ]) {
    if (!apps.appWindows(id).length) await apps.openApp(id);
    const win = apps.appWindows(id)[0];
    if (!win) throw new Error(`${id} did not mount`);
    win.setGeometry({ left, top: 100 });
    const tip = find(
      win,
      (node) =>
        node.kind === "text" && (widgetKernel(node).state.content.text ?? "").length > 40,
    );
    const button = find(
      win,
      (node) => node.kind === "button" && widgetKernel(node).state.content.text === "Next Tip",
    );
    if (!tip || !button) throw new Error(`${id} is missing its tip or Next button`);
    controls[name] = { win, tip, button, content: widgetKernel(tip).state.content };
  }
  const canvas = document.querySelector("#yore-skia-desktop");
  const click = (control) => {
    const rect = control.button.measureLayout();
    const x = (rect.left + rect.right) / 2;
    const y = (rect.top + rect.bottom) / 2;
    let target = canvas || document.elementFromPoint(x, y);
    while (target?.shadowRoot?.elementFromPoint(x, y))
      target = target.shadowRoot.elementFromPoint(x, y);
    if (!target) throw new Error(`No input target at ${x}, ${y}`);
    for (const type of ["pointermove", "pointerdown", "pointerup"])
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
  const originals = new Map();
  const values = new Map();
  const listeners = new Map();
  for (const [name, control] of Object.entries(controls)) {
    const content = control.content;
    const original = Object.getOwnPropertyDescriptor(content, "text");
    let value = content.text;
    originals.set(name, original);
    values.set(name, () => value);
    Object.defineProperty(content, "text", {
      configurable: true,
      enumerable: true,
      get: () => value,
      set: (next) => {
        const before = value;
        value = next;
        if (next !== before) listeners.get(name)?.(performance.now());
      },
    });
  }
  const longTasks = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTasks.push(entry.duration);
  });
  observer.observe({ entryTypes: ["longtask"] });
  let lastBeat = performance.now();
  let worstGap = 0;
  let beating = true;
  const beat = () => {
    const now = performance.now();
    worstGap = Math.max(worstGap, now - lastBeat);
    lastBeat = now;
    if (beating) setTimeout(beat, 16);
  };
  setTimeout(beat, 16);
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const samples = [];
  const started = performance.now();
  try {
    const pairs = globalThis.__tipsProbePairs ?? 25;
    for (let i = 0; i < pairs * 2; i++) {
      const name = ["worker", "main", "main", "worker"][i % 4];
      const control = controls[name];
      const before = values.get(name)();
      let changed;
      const answer = new Promise((resolve) => (changed = resolve));
      listeners.set(name, changed);
      const inputAt = performance.now();
      click(control);
      const dispatchAt = performance.now();
      const changedAt = await Promise.race([answer, pause(1000).then(() => null)]);
      listeners.delete(name);
      samples.push({
        index: i,
        name,
        inputToUpdate: changedAt === null ? null : changedAt - inputAt,
        dispatchMs: dispatchAt - inputAt,
        before,
        after: values.get(name)(),
      });
      await pause(40);
    }
  } finally {
    for (const [name, control] of Object.entries(controls)) {
      const original = originals.get(name);
      const value = values.get(name)();
      if (original && "value" in original)
        Object.defineProperty(control.content, "text", { ...original, value });
      else if (original) Object.defineProperty(control.content, "text", original);
      else Object.defineProperty(control.content, "text", { value, writable: true });
    }
    beating = false;
    longTasks.push(...observer.takeRecords().map((entry) => entry.duration));
    observer.disconnect();
  }
  const quantile = (items, p) => {
    const sorted = items.filter((item) => item !== null).sort((a, b) => a - b);
    return sorted.length ? +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2) : null;
  };
  const stats = (name) => {
    const subset = samples.filter((sample) => sample.name === name);
    return {
      n: subset.length,
      missed: subset.filter((sample) => sample.inputToUpdate === null).length,
      clickP50: quantile(subset.map((sample) => sample.inputToUpdate), 0.5),
      clickP95: quantile(subset.map((sample) => sample.inputToUpdate), 0.95),
      dispatchP50: quantile(subset.map((sample) => sample.dispatchMs), 0.5),
    };
  };
  const differences = [];
  for (let i = 0; i < samples.length; i += 2) {
    const pair = samples.slice(i, i + 2);
    const worker = pair.find((sample) => sample.name === "worker")?.inputToUpdate;
    const main = pair.find((sample) => sample.name === "main")?.inputToUpdate;
    if (worker !== null && main !== null) differences.push(worker - main);
  }
  return {
    renderer: canvas ? "skia" : "dom",
    pairs: samples.length / 2,
    worker: stats("worker"),
    main: stats("main"),
    pairedAddedP50: quantile(differences, 0.5),
    pairedAddedP95: quantile(differences, 0.95),
    wallMs: +(performance.now() - started).toFixed(1),
    longTasks: longTasks.length,
    longestTaskMs: longTasks.length ? Math.max(...longTasks) : 0,
    worstHeartbeatGapMs: +worstGap.toFixed(1),
    env: {
      cores: navigator.hardwareConcurrency,
      dpr: devicePixelRatio,
      chrome: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0],
      isolated: crossOriginIsolated,
    },
    samples,
  };
})();
