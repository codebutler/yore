// Run in a visible agent-browser page after registering the temporary
// calc-native-control alias documented in #2013. Compare bundled Wren Calc's
// worker `=` button with the same native Calc view on main. Four 25-pair
// batches provide 100 adjacent, ABBA-ordered pairs per renderer.
// bunx agent-browser --session <name> eval --stdin < scripts/diagnose-wrench-calc-hop.js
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
    ["wren", "calc", 100],
    ["native", "calc-native-control", 400],
  ]) {
    if (!apps.appWindows(id).length) await apps.openApp(id);
    for (let attempt = 0; !apps.appWindows(id).length && attempt < 100; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    const win = apps.appWindows(id)[0];
    if (!win) throw new Error(`${id} did not mount`);
    win.setGeometry({ left, top: 100 });
    const display = find(
      win,
      (node) =>
        node.kind === "text" &&
        widgetKernel(node).state.semantics.label === "Calculator display",
    );
    if (!display) throw new Error(`${id} has no display`);
    const buttons = Object.fromEntries(
      ["1", "+", "="].map((label) => {
        const node = find(
          win,
          (candidate) =>
            candidate.kind === "button" && widgetKernel(candidate).state.content.text === label,
        );
        if (!node) throw new Error(`${id} has no ${label} button`);
        return [label, node];
      }),
    );
    controls[name] = { win, display, buttons, content: widgetKernel(display).state.content };
  }
  const canvas = document.querySelector("#yore-skia-desktop");
  const click = (control, label) => {
    const rect = control.buttons[label].measureLayout();
    const x = (rect.left + rect.right) / 2;
    const y = (rect.top + rect.bottom) / 2;
    let target = canvas || document.elementFromPoint(x, y);
    while (target?.shadowRoot?.elementFromPoint(x, y))
      target = target.shadowRoot.elementFromPoint(x, y);
    if (!target) throw new Error(`No input target for ${label} at ${x}, ${y}`);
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
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Start both calculators with a nonzero operand. Subsequent +, 1, =
  // rounds change the display every time, including after a prior result.
  for (const control of Object.values(controls)) {
    if (control.content.text === "0") {
      click(control, "1");
      await pause(80);
    }
  }
  const longTasks = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTasks.push(entry.duration);
  });
  observer.observe({ entryTypes: ["longtask"] });
  let lastBeat = performance.now();
  let worstGap = 0;
  let beating = true;
  const heartbeat = () => {
    const now = performance.now();
    worstGap = Math.max(worstGap, now - lastBeat);
    lastBeat = now;
    if (beating) setTimeout(heartbeat, 16);
  };
  setTimeout(heartbeat, 16);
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
        const previous = value;
        value = next;
        if (next !== previous) listeners.get(name)?.(performance.now());
      },
    });
  }
  const samples = [];
  const started = performance.now();
  try {
    const pairs = globalThis.__calcProbePairs ?? 25;
    for (let i = 0; i < pairs * 2; i++) {
      const name = ["wren", "native", "native", "wren"][i % 4];
      const control = controls[name];
      click(control, "+");
      await pause(25);
      click(control, "1");
      await pause(25);
      const before = values.get(name)();
      let changed;
      const answer = new Promise((resolve) => (changed = resolve));
      listeners.set(name, changed);
      const inputAt = performance.now();
      click(control, "=");
      const dispatchAt = performance.now();
      const changedAt = await Promise.race([answer, pause(1000).then(() => null)]);
      listeners.delete(name);
      const after = values.get(name)();
      samples.push({
        index: i,
        name,
        inputToUpdate: changedAt === null ? null : changedAt - inputAt,
        dispatchMs: dispatchAt - inputAt,
        before,
        after,
      });
      await pause(20);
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
    const worker = pair.find((sample) => sample.name === "wren")?.inputToUpdate;
    const native = pair.find((sample) => sample.name === "native")?.inputToUpdate;
    if (worker !== null && native !== null) differences.push(worker - native);
  }
  return {
    renderer: canvas ? "skia" : "dom",
    pairs: samples.length / 2,
    wren: stats("wren"),
    native: stats("native"),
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
