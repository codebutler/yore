// Run through agent-browser in a booted desktop; the Page probe works on both renderers.
export async function measure(action) {
  // Exclude fixture construction in the caller's task (e.g. parsing its tree).
  await new Promise((resolve) => setTimeout(resolve, 0));
  const tasks = [];
  const observer = new PerformanceObserver((list) =>
    tasks.push(...list.getEntries().map((entry) => entry.duration)),
  );
  observer.observe({ type: "longtask" });
  let running = true, last = performance.now(), gap = 0;
  const tick = () => {
    const now = performance.now();
    gap = Math.max(gap, now - last);
    last = now;
    if (running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  await new Promise(requestAnimationFrame);
  let heartbeat = performance.now(), mainGap = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    mainGap = Math.max(mainGap, now - heartbeat);
    heartbeat = now;
  }, 4);
  const start = performance.now();
  await action();
  const wall = performance.now() - start;
  await new Promise((resolve) => setTimeout(resolve, 100));
  running = false;
  clearInterval(timer);
  observer.disconnect();
  return { wall, gap, mainGap, longTasks: tasks };
}

export async function setup(length = 100000) {
  const [{ loadDrawingKit }, { SkiaText }, { loadCoreFontAssets },
    { prepareSkiaRichProfile }, { parseRichHtml }, { wordProcessorPolicy }] = await Promise.all([
    import("../../sdk/platform/drawing/canvaskit-surface.ts"),
    import("../../sdk/platform/renderer/skia-text.ts"),
    import("../../sdk/platform/font-assets.ts"),
    import("../../sdk/platform/renderer/skia-rich-profile.ts"),
    import("../../sdk/platform/renderer/rich-text-html.ts"),
    import("../../sdk/platform/renderer/rich-text-policy.ts"),
  ]);
  const kit = await loadDrawingKit({ root: new URL("../../", import.meta.url).href });
  const fonts = await loadCoreFontAssets(async (path) =>
    (await fetch(new URL("../../" + path, import.meta.url))).arrayBuffer(),
    { documentFamilies: true });
  const text = new SkiaText(kit, fonts);
  const source = "abcdefghij".repeat(Math.ceil(length / 10)).slice(0, length);
  const root = parseRichHtml("<p>" + source + "</p>", wordProcessorPolicy(() => false)).root;
  const surface = kit.MakeSurface(640, 200), canvas = surface.getCanvas();
  let layout, submissionMs, firstDrawMs, preparationMs;
  const first = await measure(async () => {
    const start = performance.now();
    const adapter = {
      editingLayoutAsync: (...args) => text.richEditingLayout
        ? text.richEditingLayout(() => {}, ...args) : text.editingLayoutAsync(...args),
      resolveFontFamily: (name) => text.resolveFontFamily(name),
      fontFamilies: (role) => text.fontFamilies(role),
      fontMetrics: (...args) => text.fontMetrics(...args),
    };
    const pending = prepareSkiaRichProfile(adapter, root, 640,
      { color: () => kit.BLACK, icon: () => {} }, new AbortController().signal);
    submissionMs = performance.now() - start;
    layout = await pending;
    preparationMs = performance.now() - start;
    const drawing = performance.now();
    canvas.clear(kit.WHITE);
    layout.draw(canvas, 0, 0, { top: 0, bottom: 200 }, kit);
    surface.flush();
    firstDrawMs = performance.now() - drawing;
    while (layout.paintReady && !layout.paintReady({ top: 0, bottom: 200 })) {
      if (performance.now() - start > 5000) throw new Error("Rich paragraph tiles did not arrive");
      await new Promise((resolve) => setTimeout(resolve, 16));
      text.beginFrame();
      canvas.clear(kit.WHITE);
      layout.draw(canvas, 0, 0, { top: 0, bottom: 200 }, kit);
      surface.flush();
    }
  });
  layout.dispose();
  await text.layoutsSettled();
  text.dispose();
  surface.dispose();
  return { length, submissionMs, preparationMs, firstDrawMs, first,
    cores: navigator.hardwareConcurrency, dpr: devicePixelRatio };
}

export async function page(length = 100000, paragraphs = 1) {
  const apps = await import("../../sdk/system/apps.ts");
  const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("../../sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
  if (!getAllInstanceWindows("page").length) await apps.openApp("page");
  const entry = getAllInstanceWindows("page")
    .map((win) => getWindowInstance(win, pageWindowInstanceKey)).find((e) => e?.surface);
  if (!entry) throw new Error("Page not open");
  entry.win.bringToFront();
  const editor = entry.surface;
  const source = "abcdefghij".repeat(Math.ceil(length / 10)).slice(0, length);
  const html = Array.from({ length: paragraphs }, (_, index) => {
    const part = source.slice(Math.floor(index * length / paragraphs), Math.floor((index + 1) * length / paragraphs));
    const prefix = String(index).padStart(8, "0");
    return "<p>" + (paragraphs > 1 ? (prefix + part).slice(0, part.length) : part) + "</p>";
  }).join("");
  const first = await measure(() => editor.receiveHtml(html));
  editor.focus();
  const caret = await measure(async () => {
    const end = editor.length() - 1;
    editor.select({ from: end, to: end });
    await editor.checkpointHtml();
  });
  const keys = [];
  for (let i = 0; i < 6; i++) keys.push(await measure(() => editor.insertInline("q")));
  globalThis.richPage = { entry, editor };
  return { length, paragraphs, first, caret, keys, selection: editor.selection(),
    cores: navigator.hardwareConcurrency, dpr: devicePixelRatio,
    renderer: new URL(location.href).searchParams.get("renderer") ?? "DOM" };
}

export async function continuousTyping(count = 20) {
  const { editor } = globalThis.richPage;
  const { SkiaText } = await import("../../sdk/platform/renderer/skia-text.ts");
  const { SkiaRichText } = await import("../../sdk/platform/renderer/skia-rich-text.ts");
  const drawText = SkiaText.prototype.draw, drawRich = SkiaRichText.prototype.draw;
  let loadingPaints = 0, paints = 0;
  let port, ready;
  const painted = new Promise((resolve) => { ready = resolve; });
  SkiaText.prototype.draw = function (...args) {
    if (args[1] === "Preparing document…") loadingPaints++;
    return drawText.apply(this, args);
  };
  SkiaRichText.prototype.draw = function (...args) {
    paints++;
    if (this.id === editor.id) { port = this; ready(); }
    return drawRich.apply(this, args);
  };
  const latencies = [];
  let timer;
  try {
    editor.focus();
    await painted;
    globalThis.richPage.port = port;
    const result = await measure(async () => {
      const pending = [];
      await new Promise((resolve) => {
        timer = setInterval(() => {
          const start = performance.now();
          port.textInput({ type: "text", text: "q" });
          pending.push(editor.checkpointHtml().then(() => latencies.push(performance.now() - start)));
          if (pending.length === count) { clearInterval(timer); resolve(); }
        }, 30);
      });
      await Promise.all(pending);
    });
    if (!paints) throw new Error("No rich-editor paints observed");
    return { result, paints, loadingPaints, latencies };
  } finally {
    clearInterval(timer);
    SkiaText.prototype.draw = drawText;
    SkiaRichText.prototype.draw = drawRich;
  }
}

export async function arrows(count = 6) {
  if (!globalThis.richPage.port) await continuousTyping(1);
  const { editor, port } = globalThis.richPage;
  const results = [];
  for (let i = 0; i < count; i++) results.push(await measure(async () => {
    port.key({ key: "ArrowLeft", modifiers: {}, composing: false });
    await editor.checkpointHtml();
  }));
  return results;
}
