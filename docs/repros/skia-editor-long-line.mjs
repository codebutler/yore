// Run via agent-browser eval in a ready ?renderer=skia desktop.
export async function setup(length = 100000) {
  if (globalThis.longEditor) {
    const old = globalThis.longEditor;
    old.editor.dispose();
    await old.editor.layoutsSettled();
    old.session.dispose();
    old.text.dispose();
    old.surface.dispose();
  }
  const [
    { loadDrawingKit },
    { SkiaText },
    { SkiaEditorSurface },
    { TextEditingSession },
    { singleFaceFontAssets },
  ] = await Promise.all([
    import("../../sdk/platform/drawing/canvaskit-surface.ts"),
    import("../../sdk/platform/renderer/skia-text.ts"),
    import("../../sdk/platform/renderer/skia-editor.ts"),
    import("../../sdk/gui/internal/text-editing.ts"),
    import("../../sdk/platform/font-assets.ts"),
  ]);
  const kit = await loadDrawingKit({ root: new URL("../../", import.meta.url).href });
  const face = await (
    await fetch(new URL("../../fonts/gf-22.woff2", import.meta.url))
  ).arrayBuffer();
  const text = new SkiaText(kit, singleFaceFontAssets({ ui: face, mono: face }));
  const session = new TextEditingSession(
    "abcdefghij".repeat(Math.ceil(length / 10)).slice(0, length),
  );
  const surface = kit.MakeSurface(640, 200),
    canvas = surface.getCanvas();
  const editor = new SkiaEditorSurface(
    kit,
    text,
    (r) => session.apply(r),
    () => {},
  );
  const box = { left: 0, top: 0, right: 640, bottom: 200, width: 640, height: 200 };
  const draw = () => {
    text.beginFrame?.();
    canvas.clear(kit.WHITE);
    editor.draw(canvas, box, kit.BLACK, kit.BLUE, true);
    surface.flush();
  };
  let firstDrawMs = null;
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      const start = performance.now();
      draw();
      if (firstDrawMs === null) firstDrawMs = performance.now() - start;
      await editor.layoutsSettled();
      if (editor.caret) return;
    }
    throw new Error("layout did not settle");
  };
  const measure = async (action) => {
    let gap = 0,
      last = performance.now(),
      running = true;
    const tasks = [];
    const observer = new PerformanceObserver((list) =>
      tasks.push(...list.getEntries().map((e) => e.duration)),
    );
    observer.observe({ type: "longtask" });
    const tick = () => {
      const now = performance.now();
      gap = Math.max(gap, now - last);
      last = now;
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    await new Promise((r) => requestAnimationFrame(r));
    const start = performance.now();
    await action();
    const wall = performance.now() - start;
    await new Promise((r) => setTimeout(r, 100));
    running = false;
    observer.disconnect();
    return { wall, gap, longTasks: tasks };
  };
  const first = await measure(settle);
  const caret = await measure(async () => {
    editor.apply({ type: "select", anchor: length, focus: length });
    await settle();
  });
  const scroll = await measure(async () => {
    editor.scrollTo(length * 3, 0);
    await settle();
  });
  globalThis.longEditor = { kit, text, session, editor, surface, canvas, draw, settle };
  return {
    length,
    firstDrawMs,
    first,
    caret,
    scroll,
    cores: navigator.hardwareConcurrency,
    dpr: devicePixelRatio,
    renderer: "Skia / SwiftShader",
  };
}

export async function showWidgets(length = 100000) {
  const [{ mountToolkitInstanceWindow }, { Box, Text, CodeEditor, Input, SearchField, TextArea }] =
    await Promise.all([
      import("../../sdk/system/windows/toolkit-app.ts"),
      import("../../sdk/gui/toolkit.ts"),
    ]);
  const value = "abcdefghij".repeat(Math.ceil(length / 10)).slice(0, length);
  const result = await mountToolkitInstanceWindow(
    {
      app: "text",
      instanceKey: "perf-1997-" + Date.now(),
      title: "Long-line editing — 100K characters",
      width: 760,
      height: 550,
      center: true,
    },
    (win) => {
      const code = new CodeEditor().setValue(value).lineWrap(false).h(170);
      const input = new Input().value(value).h(28).minH(28);
      const search = new SearchField().value(value).h(28).minH(28);
      const area = new TextArea().value(value).h(90);
      win.children([
        new Box()
          .flexCol()
          .gap(8)
          .padX(12)
          .padY(12)
          .children([
            new Text().text("CodeEditor"),
            code,
            new Text().text("Input"),
            input,
            new Text().text("SearchField"),
            search,
            new Text().text("TextArea"),
            area,
          ]),
      ]);
      return { code, input, search, area };
    },
  );
  globalThis.longWidgets = result;
  return "mounted";
}

// Same settled workload on the base and changed revisions. Each draw is a
// real surface frame; caretReady measures exact current-document geometry.
export async function typing(count = 12) {
  const { editor, draw, settle } = globalThis.longEditor;
  const length = editor.apply({ type: "read" }).document.length;
  editor.apply({ type: "select", anchor: length, focus: length });
  await settle();
  for (let i = 0; i < 10; i++) {
    draw();
    await new Promise((r) => setTimeout(r, 16));
  }
  const results = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    editor.apply({ type: "text", text: "q" });
    draw();
    const firstDraw = performance.now() - start;
    const provisionalCaret = editor.caret !== null;
    for (let frame = 0; frame < 100; frame++) {
      await editor.layoutsSettled();
      draw();
      if (!editor.layoutPending && editor.caret) break;
    }
    results.push({ firstDraw, provisionalCaret, caretReady: performance.now() - start });
    await new Promise((r) => setTimeout(r, 30));
  }
  return results;
}

export async function continuousTyping() {
  const { editor, text, draw, settle } = globalThis.longEditor;
  const length = editor.apply({ type: "read" }).document.length;
  editor.apply({ type: "select", anchor: length, focus: length });
  await settle();
  for (let i = 0; i < 10; i++) {
    draw();
    await new Promise((r) => setTimeout(r, 16));
  }
  let loading = 0,
    frames = 0,
    gap = 0,
    last = performance.now();
  const original = text.draw;
  text.draw = function (...args) {
    if (args[1] === "Preparing text…") loading++;
    return original.apply(this, args);
  };
  const tasks = [];
  const observer = new PerformanceObserver((list) =>
    tasks.push(...list.getEntries().map((e) => e.duration)),
  );
  observer.observe({ type: "longtask" });
  const timer = setInterval(() => editor.apply({ type: "text", text: "q" }), 30);
  try {
    while (frames < 40) {
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      gap = Math.max(gap, now - last);
      last = now;
      draw();
      frames++;
    }
  } finally {
    clearInterval(timer);
    text.draw = original;
    observer.disconnect();
  }
  await settle();
  return { frames, loading, gap, longTasks: tasks };
}
