// Check synchronous resize/font paints, before a later frame can hide a flash.
// Run through agent-browser on the initialized desktop.
export async function verifyGhosttyScrollIndicator() {
  const { init, Terminal } = await import("/vendor/ghostty/ghostty.mjs");
  await init();
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;z-index:20000;background:white";
  document.body.append(host);
  const term = new Terminal({
    cols: 60,
    rows: 20,
    cursorBlink: false,
    scrollbar: false,
    theme: { background: "#ffffff", foreground: "#000000" },
  });
  const checks = [];
  const frame = () => new Promise(requestAnimationFrame);
  try {
    term.open(host);
    term.write("history\r\n".repeat(100));
    await frame();
    await frame();
    const canvas = host.querySelector("canvas");
    const context = canvas.getContext("2d");
    const assertHidden = (label) => {
      // Short text leaves this entire strip blank. Sample both track and thumb.
      const x = canvas.width - Math.round(8 * devicePixelRatio);
      const pixels = context.getImageData(x, 0, 1, canvas.height).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] !== 255 || pixels[i + 1] !== 255 || pixels[i + 2] !== 255) {
          throw Error(`${String(label)}: unexpected scrollbar pixel at row ${String(i / 4)}`);
        }
      }
      checks.push(label);
    };
    assertHidden("output respects scrollbar:false");
    for (let i = 0; i < 3; i++) {
      term.resize(60, 18);
      assertHidden("toolbar opening resize has no synchronous scrollbar flash");
      await frame();
      assertHidden("toolbar opening remains clear on the next frame");
      term.resize(60, 20);
      assertHidden("toolbar closing resize has no synchronous scrollbar flash");
      await frame();
    }
    term.resize(70, 20);
    assertHidden("width resize respects scrollbar:false");
    term.options.fontSize = 18;
    assertHidden("font size change respects scrollbar:false");
    term.options.fontFamily = "serif";
    assertHidden("font family change respects scrollbar:false");
    term.scrollToLine(30);
    await frame();
    await frame();
    assertHidden("scrollback navigation respects scrollbar:false");
    // Control: the sampled strip detects the built-in indicator when enabled.
    term.options.scrollbar = true;
    term.scrollToLine(35);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const pixel = context.getImageData(
      canvas.width - Math.round(8 * devicePixelRatio),
      Math.round(10 * devicePixelRatio),
      1,
      1,
    ).data;
    if (pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255) {
      throw Error("enabled scrollbar control did not paint");
    }
    checks.push("explicitly enabled built-in scrollbar still paints");
    return checks;
  } finally {
    term.dispose();
    host.remove();
  }
}
