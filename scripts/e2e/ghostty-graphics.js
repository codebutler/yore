// Run after opening the app with agent-browser (user/saver/welcome flags):
// bunx agent-browser eval "(async () => (await import('/scripts/e2e/ghostty-graphics.js')).verifyGhosttyGraphics())()"
// Real canvas/WASM assertions, no mocked protocol handlers or browser driver.
export async function verifyGhosttyGraphics() {
  const { init, Terminal } = await import("/vendor/ghostty/ghostty.mjs");
  await init();
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:0;top:0;width:480px;height:240px;z-index:20000;background:white";
  document.body.append(host);
  const term = new Terminal({
    cols: 40,
    rows: 12,
    fontSize: 16,
    cursorBlink: false,
    theme: { background: "#ffffff", foreground: "#000000" },
  });
  term.open(host);
  /** @type {string[]} */
  const replies = [];
  term.onData((/** @type {unknown} */ s) => {
    if (typeof s !== "string") throw new Error("Ghostty emitted non-text data");
    replies.push(s);
  });
  const wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  /** @param {string} s */
  const write = async (s) => {
    term.write(new TextEncoder().encode(s));
    await wait();
  };
  /** @param {string} s */
  const gfx = (s) => `\x1b_G${s}\x1b\\`;
  const canvas = host.querySelector("canvas");
  if (!canvas) throw new Error("Ghostty canvas is missing");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Ghostty canvas context is missing");
  const renderer = /** @type {unknown} */ (term.renderer);
  if (
    !renderer ||
    typeof renderer !== "object" ||
    !("getMetrics" in renderer) ||
    typeof renderer.getMetrics !== "function" ||
    !("render" in renderer) ||
    typeof renderer.render !== "function"
  )
    throw new Error("Ghostty renderer ABI is unavailable");
  const metrics = /** @type {unknown} */ (Reflect.apply(renderer.getMetrics, renderer, []));
  if (
    !metrics ||
    typeof metrics !== "object" ||
    !("width" in metrics) ||
    typeof metrics.width !== "number" ||
    !("height" in metrics) ||
    typeof metrics.height !== "number"
  )
    throw new Error("Ghostty cell metrics are unavailable");
  const cw = metrics.width,
    ch = metrics.height;
  const wasm = /** @type {unknown} */ (term.wasmTerm);
  if (
    !wasm ||
    typeof wasm !== "object" ||
    !("iterPlacements" in wasm) ||
    typeof wasm.iterPlacements !== "function" ||
    !("getKittyGraphics" in wasm) ||
    typeof wasm.getKittyGraphics !== "function"
  )
    throw new Error("Ghostty graphics ABI is unavailable");
  /** @param {number} x @param {number} y */
  const pixel = (x, y) => [
    ...ctx.getImageData(Math.round(x * devicePixelRatio), Math.round(y * devicePixelRatio), 1, 1)
      .data,
  ];
  /** @param {unknown} a @param {unknown} b @param {string} label */
  const equal = (a, b, label) => {
    if (JSON.stringify(a) !== JSON.stringify(b))
      throw Error(label + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
  };
  try {
    await write(gfx("a=q,f=24,s=1,v=1,i=9;/wAA"));
    equal(replies.splice(0), [gfx("i=9;OK")], "query");
    await write(gfx("a=T,f=32,s=1,v=1,i=1,c=6,r=4,q=2;/wAAgA"));
    const first = pixel(cw * 2, ch * 2);
    Reflect.apply(renderer.render, renderer, [wasm, true, 0, term]);
    equal(pixel(cw * 2, ch * 2), first, "alpha stability");
    await write("\x1b[H" + gfx("a=T,f=32,s=1,v=1,i=1,c=6,r=4,q=2;AAD//w=="));
    equal(pixel(cw * 2, ch * 2), [0, 0, 255, 255], "replacement");
    await write(gfx("a=d,d=I,i=1"));
    equal(pixel(cw * 2, ch * 2), [255, 255, 255, 255], "delete restores background");
    await write("\x1b[H" + gfx("a=T,f=24,s=1,v=1,i=2,c=6,r=4,q=2;/wAA") + "\r\n".repeat(16));
    const graphics = /** @type {unknown} */ (Reflect.apply(wasm.getKittyGraphics, wasm, []));
    const placements = /** @type {unknown} */ (
      Reflect.apply(wasm.iterPlacements, wasm, [graphics, false])
    );
    /** The vendor returns an iterable; its entries stay unknown until inspected.
     * @param {unknown} value @returns {value is Iterable<unknown>} */
    function iterable(value) {
      return (
        value !== null &&
        (typeof value === "object" || typeof value === "function") &&
        Symbol.iterator in value &&
        typeof value[Symbol.iterator] === "function"
      );
    }
    if (!iterable(placements)) throw new Error("Ghostty placements are not iterable");
    const placement = [...placements].at(0);
    if (
      !placement ||
      typeof placement !== "object" ||
      !("viewportRow" in placement) ||
      typeof placement.viewportRow !== "number"
    )
      throw new Error("Ghostty placement row is missing");
    const row = placement.viewportRow;
    term.scrollToLine(term.getScrollbackLength());
    await wait();
    equal(
      pixel(cw * 2, (row + term.getViewportY() + 1) * ch),
      [255, 0, 0, 255],
      "scrollback image",
    );
    await write(gfx("a=d,d=A") + "\x1b[2J\x1b[H\x1b]11;#123456\x1b\\\x1b]11;?\x1b\\");
    equal(pixel(cw * 2, ch * 2), [18, 52, 86, 255], "native background");
    equal(replies.splice(0), ["\x1b]11;rgb:1212/3434/5656\x1b\\"], "single color response");
    term.options.theme = { background: "#ffffff", foreground: "#000000" };
    await write("\x1b]111\x1b\\");
    equal(pixel(cw * 2, ch * 2), [255, 255, 255, 255], "native background reset");
    await write(
      "\x1b[2J\x1b[H" +
        gfx(
          "a=T,f=100,i=3,c=6,r=4,q=2;iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwgbGIA0EDD8BwBC1Ah5anaOXwAAAABJRU5ErkJggg==",
        ),
    );
    equal(pixel(cw, ch / 2), [255, 0, 0, 255], "PNG rendering");
    await write(
      gfx("a=d,d=A") +
        "\x1b[2J\x1b[H" +
        gfx("a=T,f=24,s=1,v=1,i=4,c=4,r=3,z=-1,q=2;AAD/") +
        "\x1b[H\x1b[43m    \x1b[0m",
    );
    equal(pixel(cw * 2, ch / 2), [0, 0, 255, 255], "image above background below text");
    await write(
      gfx("a=d,d=A") +
        "\x1b[2J\x1b[H" +
        gfx("a=T,f=24,s=1,v=1,i=4,c=4,r=3,z=-1073741825,q=2;AAD/") +
        "\x1b[H\x1b[43m    \x1b[0m",
    );
    if (pixel(cw * 2, ch / 2)[2] === 255) throw Error("image below explicit background");
    await write(
      gfx("a=d,d=A") +
        "\x1b[2J\x1b[H" +
        gfx("a=T,f=24,s=2,v=2,i=5,c=4,r=3,x=1,y=0,w=1,h=1,X=5,Y=6,q=2;/wAAAP8AAAD///8A"),
    );
    equal(pixel(2, 2), [255, 255, 255, 255], "placement offset");
    equal(pixel(cw * 3, ch / 2), [0, 255, 0, 255], "source crop");
    return {
      pass: true,
      checks: [
        "graphics query",
        "alpha stability",
        "same-id replacement",
        "deletion",
        "scrollback image",
        "native color and single response",
        "color reset",
        "PNG rendering",
        "z layers",
        "offsets and cropping",
      ],
    };
  } finally {
    term.dispose();
    host.remove();
  }
}
