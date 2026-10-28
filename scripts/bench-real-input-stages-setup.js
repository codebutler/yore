// Install via agent-browser eval --stdin on the same browser session used by
// scripts/bench-real-input-stages-cdp.mjs. Diagnostic only; no synthetic input.
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const { WidgetNode } = await import("/sdk/gui/widget-kernel.ts");
  const { DesktopInputRouter } =
    await import("/sdk/system/windows/internal/desktop-input-router.ts");
  const id = "glyphs-main-control";
  if (!apps.appWindows(id).length) await apps.openApp(id);
  const find = (node, test) => {
    if (test(node)) return node;
    for (const child of node.childNodes) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  };
  let win;
  let grid;
  for (let attempt = 0; attempt < 200; attempt++) {
    win = apps.appWindows(id)[0];
    grid = win && find(win, (node) => node.childNodes.length > 100);
    if (grid?.childNodes.length >= 24) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!win || !grid || grid.childNodes.length < 24) throw new Error("Glyphs grid not ready");
  win.setGeometry({ left: 20, top: 60 });
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const samples = [];
  let current = null;
  const mark = (name, extra) => {
    if (current) current.marks.push({ name, at: performance.now(), ...extra });
  };
  const origPointer = DesktopInputRouter.prototype.pointer;
  DesktopInputRouter.prototype.pointer = function (sample, admission) {
    if (sample.type === "down" || sample.type === "up") mark(`router.${sample.type}.start`);
    try {
      return origPointer.call(this, sample, admission);
    } finally {
      if (sample.type === "down" || sample.type === "up") mark(`router.${sample.type}.end`);
    }
  };
  const origDispatch = WidgetNode.prototype._dispatch;
  WidgetNode.prototype._dispatch = function (event, phase, isCurrent) {
    if (event.type === "press" && current) {
      if (!current.kernelStarted) {
        current.kernelStarted = true;
        mark("kernel.press.start", { id: this.id, phase });
      }
      if (this.id === current.tileId && phase === "bubble") mark("app.handler.start");
    }
    try {
      return origDispatch.call(this, event, phase, isCurrent);
    } finally {
      if (event.type === "press" && current && this.id === current.tileId && phase === "bubble")
        mark("app.handler.end");
    }
  };
  const onEvent = (event) => {
    if (!current) return;
    if (event.type === "pointerdown" || event.type === "pointerup" || event.type === "click")
      mark(`event.${event.type}.capture`, {
        eventTimestamp: event.timeStamp,
        trusted: event.isTrusted,
      });
  };
  for (const type of ["pointerdown", "pointerup", "click"])
    document.addEventListener(type, onEvent, true);
  globalThis.__realInputProbe = {
    samples,
    prepare(index) {
      const tileIndex = 1 + (index % 9);
      const tile = grid.childNodes[tileIndex];
      current = { index, tileId: tile.id, kernelStarted: false, marks: [] };
      samples.push(current);
      return { x: 20 + 185 + tileIndex * 36, y: win.frame().top + 82 };
    },
    finish() {
      const value = current;
      current = null;
      return value;
    },
    restore() {
      DesktopInputRouter.prototype.pointer = origPointer;
      WidgetNode.prototype._dispatch = origDispatch;
      for (const type of ["pointerdown", "pointerup", "click"])
        document.removeEventListener(type, onEvent, true);
      current = null;
    },
  };
  return {
    renderer: location.search.includes("renderer=skia") ? "skia" : "dom",
    tiles: grid.childNodes.length,
  };
})();
