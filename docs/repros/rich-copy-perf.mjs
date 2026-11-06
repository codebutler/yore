// In a SW-controlled desktop, call run() through agent-browser eval. Measures
// clipboard capture, including the full-source payload, without loading Page.
export async function run(strategy = "worker", renderer = "dom") {
  const { bindModuleWorkerFactory, hasModuleWorkerFactory } =
    await import("/sdk/platform/make-worker.ts");
  const unbind =
    strategy === "worker" && !hasModuleWorkerFactory()
      ? bindModuleWorkerFactory((url) => new Worker(url, { type: "module" }))
      : null;
  const { writeRichClipboard } = await import("/sdk/platform/renderer/dom/rich-text-clipboard.ts");
  const { buildRichTextProjection } =
    await import("/sdk/platform/renderer/dom/rich-text-projection.ts");
  const { richRenderedText } = await import("/sdk/platform/renderer/rich-rendered-text.ts");
  const { isRichEmbed } = await import("/sdk/platform/renderer/rich-text-embeds.ts");
  const { prepareCopiedRichText } = await import("/sdk/platform/clipboard.ts");
  const { admitRichHtmlTree } = await import("/sdk/platform/renderer/rich-text-html.ts");
  const { wordProcessorPolicy } = await import("/sdk/platform/renderer/rich-text-policy.ts");
  const { prepareRichClipboardPayload, richClipboardShouldOffload } =
    await import("/sdk/platform/renderer/rich-clipboard-payload.ts");
  const ns = "http://www.w3.org/1999/xhtml";
  const editor = document.createElement("div");
  const wrapper = document.createElement("div");
  wrapper.append(editor);
  document.body.append(wrapper);
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  let written;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: async ([item]) => {
        await Promise.all([item.getType("text/plain"), item.getType("text/html")]);
        written = item;
      },
    },
  });
  const results = [];
  const writeLegacy = (owner, editor, cut) => {
    let resolve;
    let reject;
    const content = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const prepared = content.then(({ text, html }) => prepareCopiedRichText(text, html));
    const text = prepared.then((value) => new Blob([value.text], { type: "text/plain" }));
    const html = prepared.then((value) => new Blob([value.html], { type: "text/html" }));
    const publication = navigator.clipboard.write([
      new ClipboardItem({ "text/plain": text, "text/html": html }),
    ]);
    const write = async (fragment, signal) => {
      const projection = await buildRichTextProjection(editor.ownerDocument, fragment.root, {
        signal,
      });
      const clone = editor.cloneNode(false);
      clone.style.cssText =
        "position:fixed;opacity:0;pointer-events:none;width:0;height:auto;left:0;top:0";
      projection.install(clone);
      editor.parentElement.append(clone);
      clone.remove();
      projection.expandDetachedSource();
      resolve({ text: richRenderedText(fragment.root, isRichEmbed), html: clone.innerHTML });
      await publication;
    };
    return (cut ? owner.cutInput(write) : owner.copyInput(write)).catch((error) => {
      reject(error);
      throw error;
    });
  };
  const writeSkia = (owner, _editor, cut) => {
    const write = async (fragment, signal) => {
      const payload =
        strategy === "legacy" || !richClipboardShouldOffload(fragment.offsetText.length)
          ? {
              text: richRenderedText(fragment.root, isRichEmbed),
              html: admitRichHtmlTree(
                fragment.root,
                wordProcessorPolicy(() => true),
              ).html,
            }
          : await prepareRichClipboardPayload(fragment.root, "skia", signal);
      const { text, html } = prepareCopiedRichText(payload.text, payload.html);
      written = {
        getType: async (type) => new Blob([type === "text/plain" ? text : html], { type }),
      };
    };
    return cut ? owner.cutInput(write) : owner.copyInput(write);
  };
  try {
    for (const length of [1024, 1_048_576, 10_485_760]) {
      const unit = "lorem & ipsum dolor sit amet  ";
      const source =
        renderer === "skia"
          ? `${unit.repeat(Math.ceil(length / unit.length)).slice(0, length - 3)}END`
          : `${"x".repeat(length - 3)}END`;
      const root = {
        nodeType: 11,
        namespace: null,
        attributes: {},
        childNodes: [
          {
            nodeType: 1,
            tagName: "P",
            namespace: ns,
            attributes: {},
            childNodes: [
              {
                nodeType: 3,
                namespace: null,
                attributes: {},
                childNodes: [],
                data: source,
              },
            ],
          },
        ],
      };
      const expectedText = renderer === "skia" ? richRenderedText(root, isRichEmbed) : source;
      const expectedHtml =
        renderer === "skia"
          ? admitRichHtmlTree(
              root,
              wordProcessorPolicy(() => true),
            ).html
          : `<p>${source}</p>`;
      const fragment = { root, offsetText: source, revision: 1 };
      let deleted = false;
      const owner = {
        copyInput: async (write) => write(fragment, new AbortController().signal),
        cutInput: async (write) => {
          await write(fragment, new AbortController().signal);
          deleted = true;
        },
      };
      for (const cut of [false, true]) {
        written = undefined;
        const tasks = [];
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries())
            tasks.push({
              start: entry.startTime,
              duration: entry.duration,
              name: entry.name,
              attribution: entry.attribution?.map((value) => value.name),
            });
        });
        observer.observe({ entryTypes: ["longtask"] });
        let active = true;
        let previous = performance.now();
        let worstFrameGap = 0;
        const frame = () => {
          if (!active) return;
          const now = performance.now();
          worstFrameGap = Math.max(worstFrameGap, now - previous);
          previous = now;
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const started = performance.now();
        await (
          renderer === "skia" ? writeSkia : strategy === "legacy" ? writeLegacy : writeRichClipboard
        )(owner, editor, cut);
        const wallMs = performance.now() - started;
        const ended = performance.now();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        active = false;
        await new Promise((resolve) => setTimeout(resolve, 0));
        observer.disconnect();
        const activeTasks = tasks.filter(
          (task) => task.start < ended && task.start + task.duration > started,
        );
        const [text, html] = await Promise.all([
          written.getType("text/plain").then((blob) => blob.text()),
          written.getType("text/html").then((blob) => blob.text()),
        ]);
        if (text !== expectedText || html !== expectedHtml)
          throw new Error(`clipboard bytes differ for ${length} ${cut ? "cut" : "copy"}`);
        if (cut !== deleted) throw new Error("cut committed before publication");
        results.push({
          length,
          operation: cut ? "cut" : "copy",
          wallMs,
          worstFrameGap,
          worstLongTask: Math.max(0, ...activeTasks.map((task) => task.duration)),
          longTasks: activeTasks.length,
          ...(length === 10_485_760
            ? {
                taskDetails: tasks.map((task) => ({
                  start: task.start - started,
                  duration: task.duration,
                  name: task.name,
                  attribution: task.attribution,
                })),
              }
            : {}),
        });
      }
    }
  } finally {
    await unbind?.();
    wrapper.remove();
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else delete navigator.clipboard;
  }
  return {
    strategy,
    renderer,
    results,
    environment: {
      cores: navigator.hardwareConcurrency,
      dpr: devicePixelRatio,
      userAgent: navigator.userAgent,
    },
  };
}
