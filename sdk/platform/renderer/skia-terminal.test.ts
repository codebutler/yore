import { required as requireFixture } from "../../std/testing/required.ts";
import { VERBATIM_TEXT_ENTRY } from "./text-entry.ts";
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
import { dispatchNativeInput } from "../native/native-input-dispatch.ts";
import { UiKeyboard } from "../ui-keyboard.ts";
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
  const surface = requireFixture(
    kit.MakeSurface(320, 160),
    "skia-terminal.test.ts:34: expected kit.MakeSurface(320, 160)",
  );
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
        requireFixture(
          image.readPixels(x, y, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-terminal.test.ts:72: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
        ),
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
    // Layout modifiers must not emit an Alt escape or Ctrl byte before TEXT_INPUT.
    for (const modified of [
      { ...key, key: "å", alt: true },
      { ...key, key: "@", code: "KeyQ", alt: true, ctrl: true },
    ]) {
      const start = data.length;
      expect(port.key(modified)).toBe(false);
      await Bun.sleep(30);
      expect(data.slice(start)).toEqual([]);
      port.textInput(modified.key);
      port.key({ ...modified, kind: "up" });
      await until(() => data.length > start);
      await Bun.sleep(30);
      expect(data.slice(start)).toEqual([modified.key]);
    }
    const shortcutStart = data.length;
    expect(port.key({ ...key, key: "c", code: "KeyC", ctrl: true })).toBe(true);
    await until(() => data.length > shortcutStart);
    expect(data.slice(shortcutStart)).toEqual(["\x03"]);
    const altShortcut = { ...key, key: "f", code: "KeyF", alt: true };
    const altStart = data.length;
    expect(port.key(altShortcut)).toBe(false);
    port.key({ ...altShortcut, kind: "up" });
    await until(() => data.length > altStart);
    expect(data.slice(altStart)).toEqual(["\x1bf"]);
    const deadStart = data.length;
    expect(port.key({ ...key, key: "Dead", alt: true })).toBe(false);
    port.textInput("é");
    await until(() => data.length > deadStart);
    expect(data.slice(deadStart)).toEqual(["é"]);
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
    expect(renderer.editingTarget()).toMatchObject({
      composing: false,
      multiline: true,
      textEntry: VERBATIM_TEXT_ENTRY,
    });
    const cancelledStart = data.length;
    renderer.textInput({ type: "preedit", text: "にほ", start: 0, length: 2 });
    expect(renderer.editingTarget()).toMatchObject({ composing: true, multiline: true });
    renderer.textInput({ type: "cancel-composition" });
    expect(renderer.editingTarget()).toMatchObject({ composing: false, multiline: true });
    expect(data.slice(cancelledStart)).toEqual([]);
    // Shift is held and reported to the program; the input method keeps the
    // key itself and sends only its text, which still arrives.
    const keyboard = new UiKeyboard();
    let shiftTaken = false;
    keyboard.push(
      "semantic-widget-input",
      (event) => {
        // As the kernel hands it on: its values, without the event's functions,
        // which no worker can be sent.
        const { kind, key: name, code, keyCode, location, shift } = event;
        const taken = port.key({ ...key, kind, key: name, code, keyCode, location, shift });
        if (event.key === "Shift") shiftTaken = taken;
        return taken;
      },
      { tier: "semantic" },
    );
    const send = (kind: number, fields: Record<number, number>, typed = "") => {
      const values = new Float64Array(16);
      values[0] = kind;
      for (const [index, value] of Object.entries(fields)) values[Number(index)] = value;
      dispatchNativeInput(
        renderer,
        keyboard,
        { root: tree, trees: () => [tree], hit: () => true, pointerOwner: undefined, capture() {} },
        { values, text: typed },
      );
    };
    send(6, { 6: 0x400000e1, 7: 225, 8: 1, 14: 1 });
    expect(shiftTaken).toBe(true);
    send(8, {}, "！");
    await until(() => data.includes("！"));
    send(7, { 6: 0x400000e1, 7: 225, 8: 0, 14: 1 });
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
      await until(() =>
        data.includes(`\x1b[<${String(32 + requireFixture(button, "mouse button"))};1;1M`),
      );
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

    port.session.send({ type: "clear-selection" });
    terminal.write(new TextEncoder().encode("\x1b[2J\x1b[H\x1b[?25h\x1b[2 qM\r"));
    await until(() => port.session.grid?.lines[0]?.[0]?.text === "M");
    port.focus(true);
    root.flush();
    renderer.draw(tree);
    const cursorImage = surface.makeImageSnapshot();
    const cw = port.session.cellWidth,
      ch = port.session.cellHeight;
    const cursorPixels = requireFixture(
      cursorImage.readPixels(0, 0, {
        width: cw,
        height: ch,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-terminal.test.ts:230: expected cursorImage.readPixels(0, 0, { width: cw, height: ch, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpac",
    );
    cursorImage.delete();
    // A hidden M leaves a uniform rectangle. A visible M has ink inside it.
    const colors = new Set<string>();
    for (let i = 0; i < cursorPixels.length; i += 4)
      colors.add(Array.from(cursorPixels.slice(i, i + 4)).join(","));
    expect(colors.size).toBeGreaterThan(2);

    terminal.write(new TextEncoder().encode("\x1b[?25l\r\n" + "scroll\r\n".repeat(2000)));
    await until(() => (port.session.grid?.scrollback ?? 0) >= 1900);
    const grid = requireFixture(
      port.session.grid,
      "skia-terminal.test.ts:246: expected port.session.grid",
    );
    expect(grid.top).toBe(grid.scrollback);
    // The history is the shared scroll bar's: a 16px gutter beside the cells
    // (x 304–320), end buttons at 0–16 and 144–160, and at the bottom the
    // minimum 16px thumb just above the down button (128–144).
    expect(port.session.size.cols).toBe(Math.floor(304 / port.session.cellWidth));
    const track = pixel(312, 80);
    expect(pixel(312, 136)).not.toEqual(track);
    expect(pixel(312, 120)).toEqual(track);
    // Pressing the thumb without moving leaves the history where it is.
    const bottom = requireFixture(
      port.session.grid,
      "skia-terminal.test.ts:256: expected port.session.grid",
    ).top;
    renderer.pointer(tree, { type: "down", x: 312, y: 136 });
    renderer.pointer(tree, { type: "up", x: 312, y: 136, buttons: 0 });
    await Bun.sleep(30);
    expect(
      requireFixture(port.session.grid, "skia-terminal.test.ts:260: expected port.session.grid")
        .top,
    ).toBe(bottom);
    // Dragging it to the top scrolls to the oldest line.
    renderer.pointer(tree, { type: "down", x: 312, y: 136 });
    renderer.pointer(tree, { type: "move", x: 312, y: 0, buttons: 1 });
    renderer.pointer(tree, { type: "up", x: 312, y: 0, buttons: 0 });
    await until(
      () =>
        requireFixture(port.session.grid, "skia-terminal.test.ts:265: expected port.session.grid")
          .top === 0,
    );
    expect(pixel(312, 24)).not.toEqual(track);
    expect(pixel(312, 136)).toEqual(track);

    // A tab grip owns its drag through release over the terminal cells.
    const phases: string[] = [];
    const grip = new Box().absolute().left(0).top(0).w(32).h(16);
    grip.onPointer((event) => {
      if (event.phase === "down") grip.capturePointer(event.pointerId);
      phases.push(event.phase);
    });
    root.child(grip);
    root.flush();
    renderer.draw(tree);
    renderer.pointer(tree, { type: "down", x: 8, y: 8, button: 0, buttons: 1 });
    renderer.pointer(tree, { type: "move", x: 240, y: 80, buttons: 1 });
    renderer.pointer(tree, { type: "up", x: 240, y: 80, button: 0, buttons: 0 });
    expect(phases.filter((phase) => ["down", "move", "up"].includes(phase))).toEqual([
      "down",
      "move",
      "up",
    ]);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
}, 10000);
