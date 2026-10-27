// In a SW-controlled desktop opened with ?user=RichHuge&saver=0&welcome=0:
//   await (await import('/docs/repros/dom-rich-long-paragraph.mjs')).page(10485760)
// Drive Page's mounted RichTextEditor, including its real editing worker.
async function pageEditor() {
  const apps = await import("../../sdk/system/apps.ts");
  const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
  const { getWindowInstance } =
    await import("../../sdk/system/windows/internal/window-instance.ts");
  if (!apps.appWindows("page").length) await apps.openApp("page");
  const entry = getWindowInstance(apps.appWindows("page")[0], pageWindowInstanceKey);
  await entry.driver.ready;
  return entry.surface;
}

export async function page(length, settleMs = 0) {
  const editor = await pageEditor();
  const runStart = performance.now();
  const longTasks = [];
  const gaps = [];
  let previousFrame = 0;
  let running = true;
  const observer = new PerformanceObserver((batch) => {
    for (const item of batch.getEntries())
      longTasks.push({ start: item.startTime, duration: item.duration });
  });
  observer.observe({ entryTypes: ["longtask"] });
  const frame = (now) => {
    if (previousFrame && now - previousFrame > 50)
      gaps.push({ start: previousFrame, duration: now - previousFrame });
    previousFrame = now;
    if (running) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const operations = [];
  const measure = async (name, operation) => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    performance.mark(`dom-rich:${name}:start`);
    const start = performance.now();
    await operation();
    const end = performance.now();
    performance.mark(`dom-rich:${name}:end`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    operations.push({
      name,
      wallMs: Math.round(end - start),
      worstGapMs: Math.round(
        Math.max(
          0,
          ...gaps
            .filter((gap) => gap.start >= start - 30 && gap.start <= end + 30)
            .map((gap) => gap.duration),
        ),
      ),
      longTasksMs: longTasks
        .filter((task) => task.start >= start && task.start <= end + 30)
        .map((task) => Math.round(task.duration)),
    });
  };
  try {
    await measure("load", () => editor.receiveHtml(`<p>${"x".repeat(length)}</p>`));
    // The owner retains the logical source-end offset. The DOM projection
    // paints its caret at the excerpt boundary if that paragraph is capped.
    await measure("select", async () => {
      editor.select({ from: length, to: length });
      await editor.checkpointHtml();
    });
    for (let i = 0; i < 6; i++)
      await measure(`insert${i}`, () =>
        editor.pasteText({ from: length + i, to: length + i }, "z"),
      );
    const settledFrom = performance.now();
    if (settleMs) await new Promise((resolve) => setTimeout(resolve, settleMs));
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    const renderer = gl?.getExtension("WEBGL_debug_renderer_info");
    return {
      length,
      operations,
      deferredLongTasksMs: longTasks
        .filter((task) => task.start >= settledFrom)
        .map((task) => Math.round(task.duration)),
      frameClockStalls:
        globalThis.yoreFrameClock?.stalls.filter((stall) => stall.at >= runStart) ?? [],
      sourceLength: editor.getHtml().length,
      environment: {
        browser: navigator.userAgent,
        renderer: "DOM",
        gl: renderer ? gl.getParameter(renderer.UNMASKED_RENDERER_WEBGL) : "unavailable",
        cores: navigator.hardwareConcurrency,
        dpr: devicePixelRatio,
      },
    };
  } finally {
    running = false;
    observer.disconnect();
  }
}

export async function neighbor(length) {
  const editor = await pageEditor();
  await editor.receiveHtml(`<p>${"x".repeat(length)}</p><p>tail</p>`);
  // The flat offset space includes a block-closing boundary after `tail`.
  const end = editor.length() - 1;
  editor.select({ from: end, to: end });
  await editor.checkpointHtml();
  await editor.pasteText({ from: end, to: end }, "!");
  const html = editor.getHtml();
  return {
    fullSource: html.startsWith(`<p>${"x".repeat(length)}</p>`),
    tailEditable: html.endsWith("<p>tail!</p>"),
    htmlLength: html.length,
  };
}
