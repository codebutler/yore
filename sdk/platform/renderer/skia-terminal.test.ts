import { bindWorkerHost } from "../worker-host.ts";
import { nativeWorkerHost } from "../native/worker-host.ts";
let releaseWorkers: (() => Promise<void>) | undefined;
beforeEach(() => {
  releaseWorkers = bindWorkerHost(nativeWorkerHost);
});
afterEach(async () => {
  await releaseWorkers?.();
});
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { TerminalSurface } from "../../gui/internal/widgets/terminal-surface.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const pause = () => new Promise((r) => setTimeout(r, 10));
async function until(ready: () => boolean) {
  const end = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > end) throw new Error("Terminal did not become ready");
    await pause();
  }
}
test("a Skia Terminal runs its real VT worker and paints ANSI, cursor, selection and Kitty images", async () => {
  const terminal = new TerminalSurface();
  const root = new Box().flow("column").w(320).h(160).child(terminal);
  const surface = kit.MakeSurface(320, 160)!;
  const bytes = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
    .buffer;
  const text = new SkiaText(kit, { ui: bytes, mono: bytes });
  const renderer = new SkiaWidgetRenderer();
  let ready = false;
  terminal.onReady(() => {
    ready = true;
  });
  const data: string[] = [];
  terminal.onData((b) => data.push(new TextDecoder().decode(b)));
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    invalidate: () => {},
    environment: {
      metrics: {
        viewportWidth: 320,
        viewportHeight: 160,
        containingWidth: 320,
        containingHeight: 160,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  const pixel = (x: number, y: number) => {
    root.flush();
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      return Array.from(
        image.readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      );
    } finally {
      image.delete();
    }
  };
  try {
    renderer.draw(tree);
    await until(() => ready);
    terminal.write(
      new TextEncoder().encode(
        "\x1b[?25l\x1b[48;2;255;0;0m  \x1b[0mhello\r\n\x1b]133;A\x07prompt\x1b]133;D;7\x07",
      ),
    );
    const port = tree.terminal(terminal.id);
    await until(() => port.session.grid?.lines[0]?.[2]?.text === "h");
    expect(pixel(2, 2)).toEqual([255, 0, 0, 255]);
    expect(terminal.marks()).toMatchObject([{ exit: 7 }]);
    port.session.send({
      type: "select",
      anchor: { row: 0, column: 2 },
      focus: { row: 0, column: 7 },
    });
    await until(() => port.session.grid?.selection?.text === "hello");
    expect(pixel(Math.round(port.session.cellWidth * 2 + 1), 1)).toEqual([191, 200, 221, 255]);
    terminal.write(
      new TextEncoder().encode("\x1b[3;1H\x1b_Ga=T,f=24,s=1,v=1,c=2,r=2,i=7,q=2;/wAA\x1b\\"),
    );
    await until(() => (port.session.grid?.images.length ?? 0) > 0);
    expect(pixel(2, Math.round(port.session.cellHeight * 2 + 2))).toEqual([255, 0, 0, 255]);
    port.session.send({
      type: "key",
      key: {
        kind: "down",
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: true,
        composing: false,
      },
    });
    await until(() => data.includes("\r"));
    const key = {
      kind: "down",
      key: "a",
      code: "KeyA",
      keyCode: 65,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: true,
      composing: false,
    } as const;
    const before = data.length;
    expect(port.key(key)).toBe(false);
    port.textInput("a");
    await until(() => data.length > before);
    expect(data.slice(before)).toEqual(["a"]);
    port.textInput("にほ", true);
    expect(port.composing).toBe(true);
    port.textInput("日本");
    await until(() => data.includes("日本"));
    expect(port.composing).toBe(false);
    terminal.write(new TextEncoder().encode("\x1b[?2004h"));
    // The host's paste provenance must survive the text-input boundary.
    port.textInput("pasted", false, true);
    await until(() => data.includes("\x1b[200~pasted\x1b[201~"));

    renderer.pointer(tree, { type: "down", x: 2 * port.session.cellWidth, y: 2, button: 0 });
    renderer.pointer(tree, { type: "up", x: 7 * port.session.cellWidth, y: 2, button: 0 });
    expect(tree.pointerLifetimes.size).toBe(0);
    expect(renderer.editingTarget()).toMatchObject({ composing: false, multiline: true });
    renderer.textInput({ type: "text", text: "host paste", source: "paste" });
    await until(() => data.includes("\x1b[200~host paste\x1b[201~"));
    renderer.pointer(tree, { type: "down", x: 2 * port.session.cellWidth, y: 2, button: 0 });
    renderer.cancelHostInput(tree, { type: "pointer", pointerId: 1 });
    expect(tree.terminalDrag).toBeNull();
    expect(tree.pointerLifetimes.size).toBe(0);
    terminal.write(new TextEncoder().encode("\x1b[?1002h\x1b[?1006h"));
    for (const [buttons, button] of [
      [4, 1],
      [2, 2],
    ]) {
      renderer.pointer(tree, { type: "down", x: 2, y: 2, button, buttons });
      renderer.pointer(tree, { type: "move", x: 2, y: 2, buttons });
      renderer.pointer(tree, { type: "up", x: 2, y: 2, button, buttons: 0 });
      await until(() => data.includes(`\x1b[<${32 + button};1;1M`));
    }
    terminal.write(new TextEncoder().encode("\x1b[?1002l\x1b[?1006l"));
    port.sync({ left: 30, top: 20, width: 250, height: 100, right: 280, bottom: 120 });
    await until(() => port.session.grid?.cols === port.session.size.cols);
    const modifiers = { shift: false, alt: false, ctrl: false };
    const y = 20 + port.session.cellHeight / 2;
    port.pointer("down", 30 + 2 * port.session.cellWidth, y, 0, modifiers);
    port.pointer("move", 30 + 7 * port.session.cellWidth, y, 0, modifiers);
    port.pointer("up", 30 + 7 * port.session.cellWidth, y, 0, modifiers);
    await until(() => port.session.grid?.selection?.text === "hello");
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
}, 10000);
