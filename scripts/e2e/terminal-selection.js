// Run through agent-browser on the initialized desktop. Real WASM/canvas,
// including an idle terminal with no cursor blink to accidentally wake it.
export async function verifyTerminalSelection() {
  const { init, Terminal } = await import("/vendor/ghostty/ghostty.mjs");
  await init();
  /** @type {string[]} */
  const checks = [];
  /** @type {{cursorBlink:boolean,ms:number}[]} */
  const latencies = [];
  const frame = () => new Promise(requestAnimationFrame);
  for (const cursorBlink of [false, true]) {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;z-index:20000;background:white";
    document.body.append(host);
    const term = new Terminal({
      cols: 80,
      rows: 24,
      cursorBlink,
      scrollbar: false,
      theme: {
        background: "#ffffff",
        foreground: "#000000",
        selectionBackground: "#336699",
      },
    });
    term.open(host);
    const canvas = host.querySelector("canvas");
    if (!canvas) throw new Error("Ghostty canvas is missing");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Ghostty 2d context is missing");
    const renderer = /** @type {unknown} */ (term.renderer);
    if (
      !renderer ||
      typeof renderer !== "object" ||
      !("getMetrics" in renderer) ||
      typeof renderer.getMetrics !== "function"
    )
      throw new Error("Ghostty metrics ABI is unavailable");
    const metrics = /** @type {unknown} */ (Reflect.apply(renderer.getMetrics, renderer, []));
    if (
      !metrics ||
      typeof metrics !== "object" ||
      !("width" in metrics) ||
      typeof metrics.width !== "number" ||
      !("height" in metrics) ||
      typeof metrics.height !== "number"
    )
      throw new Error("Ghostty cell metrics are missing");
    const cw = metrics.width,
      ch = metrics.height;
    let renders = 0;
    let renderedAt = 0;
    const off = term.onRender(() => {
      renders++;
      renderedAt = performance.now();
    });
    /** @param {string} type @param {number} col @param {number} row @param {number} [buttons] */
    const send = (type, col, row, buttons = 1) => {
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          clientX: rect.left + (col + 0.25) * cw,
          clientY: rect.top + (row + 0.25) * ch,
          button: 0,
          buttons,
        }),
      );
    };
    /** @param {number} col @param {number} row */
    const color = (col, row) =>
      [
        ...ctx.getImageData(
          (col + 0.1) * cw * devicePixelRatio,
          (row + 0.1) * ch * devicePixelRatio,
          1,
          1,
        ).data,
      ].join(",");
    /** @param {boolean} ok @param {string} label */
    const check = (ok, label) => {
      if (!ok) throw Error(`cursorBlink=${String(cursorBlink)}: ${label}`);
      checks.push(`cursorBlink=${String(cursorBlink)}: ${label}`);
    };
    try {
      term.write(
        Array.from({ length: 18 }, (_, i) => `row ${String(i)} terminal selection\r\n`).join(""),
      );
      await frame();
      await frame();
      send("mousedown", 2, 3);
      renders = 0;
      const start = performance.now();
      send("mousemove", 30, 6);
      await frame();
      await frame();
      latencies.push({ cursorBlink, ms: renderedAt - start });
      check(renders > 0, "drag schedules a frame without terminal output");
      check(color(35, 4) === "51,102,153,255", "drag paints selected cells");
      const selection = /** @type {unknown} */ (term.getSelection());
      if (typeof selection !== "string") throw new Error("Ghostty selection is not text");
      check(selection.includes("row 4 terminal selection"), "selection text matches the drag");
      renders = 0;
      for (let col = 31; col <= 60; col++) send("mousemove", col, 6);
      await frame();
      check(renders === 1, "mouse bursts coalesce into one render");
      const position = /** @type {unknown} */ (term.getSelectionPosition());
      if (
        !position ||
        typeof position !== "object" ||
        !("end" in position) ||
        !position.end ||
        typeof position.end !== "object" ||
        !("x" in position.end) ||
        typeof position.end.x !== "number"
      )
        throw new Error("Ghostty selection endpoint is missing");
      check(position.end.x === 61, "coalesced frame uses the latest endpoint");
      // Programmatic clearing uses the same invalidation path as a new click.
      term.clearSelection();
      await frame();
      await frame();
      check(color(35, 4) === "255,255,255,255", "clearing selection repaints while idle");
      send("mouseup", 60, 6, 0);
    } finally {
      off.dispose();
      term.dispose();
      host.remove();
    }
  }
  return {
    checks,
    latencies,
    environment: {
      dpr: devicePixelRatio,
      cores: navigator.hardwareConcurrency,
      visibility: document.visibilityState,
    },
  };
}
