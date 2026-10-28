// Agent-browser eval --stdin setup for raw-CDP paired Glyphs clicks.
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { widgetKernel } = await import("/sdk/gui/internal/widget-kernel-access.ts");
  const { windowFrameNode } = await import("/sdk/gui/internal/window-frame/frame-node.ts");
  const { windowBudget } = await import("/sdk/platform/window-budget.ts");
  const { windowPresentationHeld } = await import("/sdk/platform/window-work.ts");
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
  const frames = [];
  const previousKinds = new Map();
  const stopBudget = windowBudget().subscribe((frame) => {
    frames.push({
      at: frame.at,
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
      globalThis.__midFramePatchDrain = mode === "candidate";
      const tileIndex = 1 + (control.clicks++ % 9);
      const tile = control.grid.childNodes[tileIndex];
      const semantics = widgetKernel(tile).state.semantics;
      const original = Object.getOwnPropertyDescriptor(semantics, "selected");
      const before = semantics.selected;
      let value = before;
      let changed;
      const updated = new Promise((resolve) => (changed = resolve));
      Object.defineProperty(semantics, "selected", {
        configurable: true,
        enumerable: true,
        get: () => value,
        set(next) {
          value = next;
          if (next !== before) changed(performance.now());
        },
      });
      const ringStart =
        globalThis.yoreAppWorkers?.handles.get(`glyphs-mailbox-${mode}`)?.stats.frameMailboxWins ??
        0;
      current = {
        mode,
        index,
        control,
        semantics,
        original,
        value: () => value,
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
      const { semantics, original } = click;
      if (original && "value" in original)
        Object.defineProperty(semantics, "selected", { ...original, value: click.value() });
      else if (original) Object.defineProperty(semantics, "selected", original);
      else Object.defineProperty(semantics, "selected", { value: click.value(), writable: true });
      const presented = () =>
        frames.find(
          (frame) =>
            changedAt !== null &&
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
      const eligibleFrames = frames.filter(
        (entry) =>
          click.inputAt !== null &&
          entry.at >= click.inputAt &&
          entry.windows.some((item) => item.id === click.control.frameId),
      );
      const sample = {
        mode: click.mode,
        index: click.index,
        trusted: click.trusted,
        inputAt: click.inputAt,
        captureAt: click.captureAt,
        changedAt,
        presentAt: frame?.at ?? null,
        clickToPresent: frame && click.inputAt !== null ? frame.at - click.inputAt : null,
        clickToUpdate:
          changedAt !== null && click.inputAt !== null ? changedAt - click.inputAt : null,
        frameTotalMs: frame?.totalMs ?? null,
        frameWindowMs: row?.ms ?? null,
        otherWindowMs: frame && row ? frame.totalMs - row.ms - frame.desktopMs : null,
        budgetFramesToPresent: frame ? eligibleFrames.indexOf(frame) + 1 : null,
        ringWins:
          (globalThis.yoreAppWorkers?.handles.get(`glyphs-mailbox-${click.mode}`)?.stats
            .frameMailboxWins ?? 0) - click.ringStart,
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
      stopBudget();
      observer.disconnect();
      document.removeEventListener("pointerup", onUp, true);
    },
  };
  return { ready: true, controls: Object.keys(controls) };
})();
