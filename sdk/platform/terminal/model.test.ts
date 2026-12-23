import { afterEach, expect, test } from "bun:test";
import { Ghostty } from "../vendors/ghostty-vt.ts";
import { TerminalModel } from "./model.ts";
import type { TerminalOutput } from "./grid.ts";
const wasm = await WebAssembly.compile(
  await Bun.file(new URL("../../../vendor/ghostty/ghostty-vt.wasm", import.meta.url)).arrayBuffer(),
);
const models: TerminalModel[] = [];
afterEach(() => {
  for (const model of models.splice(0)) model.dispose();
});
async function create(cols = 20, rows = 5, interactive = true, cursorBlink?: boolean) {
  const events: TerminalOutput[] = [];
  let revisions = 0;
  const model = new TerminalModel(
    new Ghostty(await WebAssembly.instantiate(wasm, {})),
    {
      type: "init",
      options: interactive
        ? { mode: "interactive", cursorBlink }
        : { fontSize: 14, cursorBlink: false, convertEol: false, scrollback: 1000 },
      cols,
      rows,
      cellWidth: 8,
      cellHeight: 16,
      colors: { foreground: 0x111111, background: 0xffffff, cursor: 0x123456, palette: [] },
    },
    (event) => events.push(event),
    () => {
      revisions++;
    },
  );
  models.push(model);
  const write = (text: string) => {
    model.input({ type: "write", bytes: new TextEncoder().encode(text) });
  };
  return { model, write, events, revisions: () => revisions };
}
test("one VT emits closed cells, resolved colors, graphemes and cursor state", async () => {
  const { model, write } = await create();
  write("hé\x1b[31m界e\u0301\x1b[0m");
  const grid = model.snapshot();
  expect(grid.lines[0].slice(0, 6).map((c) => [c.text, c.width])).toEqual([
    ["h", 1],
    ["é", 1],
    ["界", 2],
    [" ", 0],
    ["é", 1],
    [" ", 1],
  ]);
  expect(grid.cursor.column).toBe(5);
  expect(grid.lines[0][2].foreground).not.toBe(grid.foreground);
  expect(structuredClone(grid)).toEqual(grid);
});
test("OSC marks follow scrolling, trim and reflow using tracked engine positions", async () => {
  const { model, write } = await create(10, 3);
  write("\x1b]133;A\x07abcdefghijklmnop\n\x1b]133;D;7\x07\x1b]133;A\x07second\n");
  expect(model.snapshot().marks.map((m) => [m.line, m.exit])).toEqual([
    [0, 7],
    [2, undefined],
  ]);
  model.input({ type: "resize", cols: 20, rows: 3, cellWidth: 8, cellHeight: 16 });
  expect(model.snapshot().marks.map((m) => m.line)).toEqual([0, 1]);
  write("line\n".repeat(10000));
  expect(model.snapshot().marks).toEqual([]);
});
test("selection and scrollback search read rendered text across wide cells and wraps", async () => {
  const { model, write, events } = await create(10, 3);
  write("hello界world\nnext\nlast\n");
  model.input({ type: "select", anchor: { row: 0, column: 0 }, focus: { row: 1, column: 5 } });
  expect(model.snapshot().selection?.text.trim()).toBe("hello界world");
  model.input({ type: "search", query: "界world", direction: 0 });
  await new Promise((r) => setTimeout(r, 150));
  expect(events.filter((e) => e.type === "search").at(-1)).toMatchObject({
    result: { total: 1, searching: false },
  });
  expect(model.snapshot().selection?.text).toBe("界world");
});
test("key modes, paste, mouse reports, notifications and native replies share the stream", async () => {
  const { model, write, events } = await create();
  write("\x1b[?1h\x1b[?2004h\x1b[?1006h\x1b[?1000h\x1b]777;notify;Title;Body\x07\x1b[5n");
  model.input({
    type: "key",
    key: {
      kind: "down",
      key: "ArrowUp",
      code: "ArrowUp",
      keyCode: 0,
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
  model.input({ type: "text", text: "paste", paste: true });
  model.input({
    type: "pointer",
    kind: "down",
    column: 1,
    row: 2,
    button: 0,
    shift: false,
    alt: false,
    ctrl: false,
  });
  expect(events).toContainEqual({
    type: "notification",
    notification: { title: "Title", body: "Body" },
  });
  expect(
    events.filter((e) => e.type === "data").map((e) => new TextDecoder().decode(e.bytes)),
  ).toEqual(["\x1b[0n", "\x1bOA", "\x1b[200~paste\x1b[201~", "\x1b[<0;2;3M"]);
});

test("a selection follows reflow and disappears with its trimmed history", async () => {
  const { model, write } = await create(10, 3);
  write("hello world\n");
  model.input({ type: "select", anchor: { row: 0, column: 0 }, focus: { row: 1, column: 1 } });
  expect(model.snapshot().selection?.text).toBe("hello world");
  model.input({ type: "resize", cols: 20, rows: 3, cellWidth: 8, cellHeight: 16 });
  expect(model.snapshot().selection).toMatchObject({
    anchor: { row: 0, column: 0 },
    focus: { row: 0, column: 11 },
    text: "hello world",
  });
  write("line\n".repeat(10000));
  expect(model.snapshot().selection).toBeNull();
});

test("alternate screen contents and colors cannot leave stale primary cells", async () => {
  const { model, write } = await create();
  write("primary");
  const before = model.snapshot();
  write("\x1b[?1049h\x1b[Hsecondary");
  expect(model.snapshot().lines[0][0].text).toBe("s");
  write("\x1b[?1049l");
  expect(model.snapshot().lines[0]).toEqual(before.lines[0]);
  write("\x1b]11;#abcdef\x07");
  expect(model.snapshot().background).toBe(0xabcdef);
  write("\x1b]111\x07");
  expect(model.snapshot().background).toBe(0xffffff);
});

test("Kitty virtual placeholders become ordinary cropped image placements in the grid", async () => {
  const { model, write } = await create();
  write("\x1b_Ga=T,f=24,s=1,v=1,c=2,r=2,U=1,i=7,q=2;/wAA\x1b\\");
  write("\x1b[38;2;0;0;7m" + String.fromCodePoint(0x10eeee, 773, 773));
  const grid = model.snapshot();
  expect(grid.images[0].pixels).toEqual(new Uint8Array([255, 0, 0, 255]));
  expect(grid.placements[0]).toMatchObject({
    image: 7,
    width: 8,
    height: 16,
    sourceWidth: 0.5,
    sourceHeight: 0.5,
  });
  expect(grid.lines[0][0].image).toBe(true);
  write("\x1b_Ga=d,d=I,i=7\x1b\\");
  expect(model.snapshot().lines[0][0].image).not.toBe(true);
});

test("console options keep raw LF and do not opt into desktop OSC effects", async () => {
  const { model, write, events } = await create(20, 5, false);
  write("x\ny\x1b]2;not a title\x07\x1b]133;A\x07");
  const grid = model.snapshot();
  expect(grid.lines[1][1].text).toBe("y");
  expect(grid.marks).toEqual([]);
  expect(grid.cursor.blinking).toBe(false);
  expect(events).toEqual([]);
});

test("double and triple clicks select words and lines in the shared model", async () => {
  const { model, write } = await create();
  write("hello world");
  const pointer = {
    type: "pointer",
    column: 7,
    row: 0,
    button: 0,
    shift: false,
    alt: false,
    ctrl: false,
  } as const;
  for (const time of [1000, 1100]) {
    model.input({ ...pointer, kind: "down", time });
    model.input({ ...pointer, kind: "up", time: time + 20 });
  }
  expect(model.snapshot().selection?.text).toBe("world");
  model.input({ ...pointer, kind: "down", time: 1200 });
  model.input({ ...pointer, kind: "up", time: 1220 });
  expect(model.snapshot().selection?.text).toBe("hello world");
});

test("bare URLs cross soft wraps and explicit OSC 8 links keep their own target", async () => {
  const { model, write } = await create(16, 4);
  write("https://example.com/path\n\x1b]8;;https://target.test\x07https://label\x1b]8;;\x07");
  const grid = model.snapshot();
  expect(grid.lines[0][0].link).toBe("https://example.com/path");
  expect(grid.lines[1][0].link).toBe("https://example.com/path");
  expect(grid.lines[2][0].link).toBe("https://target.test");
  write("\x1b[2;1Horg/new\x1b[K");
  expect(model.snapshot().lines[0][0].link).toBe("https://example.org/new");
});

test("synchronized output publishes once after the program ends its update", async () => {
  const { model, write, revisions } = await create();
  write("\x1b[?2026hfirst");
  write(" second");
  expect(revisions()).toBe(0);
  write("\x1b[?2026l");
  expect(revisions()).toBe(1);
  expect(
    model
      .snapshot()
      .lines[0].slice(0, 12)
      .map((c) => c.text)
      .join(""),
  ).toBe("first second");
});

test("interactive designer terminals can hold the cursor steady", async () => {
  const { model, write } = await create(20, 5, true, false);
  write("\x1b[?12h");
  expect(model.snapshot().cursor.blinking).toBe(false);
  const regular = await create();
  regular.write("\x1b[?12h");
  expect(regular.model.snapshot().cursor.blinking).toBe(true);
});

test("mouse motion preserves middle and right buttons in both tracking modes", async () => {
  const { heldMouseButton } = await import("./term-protocol.ts");
  for (const mode of [1002, 1003]) {
    const { model, write, events } = await create();
    write(`\x1b[?1006h\x1b[?${String(mode)}h`);
    for (const [buttons, button] of [
      [1, 0],
      [4, 1],
      [2, 2],
      [8, 128],
      [16, 129],
      [0, 3],
    ] as const) {
      events.length = 0;
      model.input({
        type: "pointer",
        kind: "move",
        column: 2,
        row: -1,
        button: heldMouseButton(buttons),
        shift: false,
        alt: false,
        ctrl: false,
      });
      const reports = events
        .filter((e) => e.type === "data")
        .map((e) => new TextDecoder().decode(e.bytes));
      expect(reports).toEqual(
        mode === 1002 && buttons === 0 ? [] : [`\x1b[<${String(32 + button)};3;1M`],
      );
    }
  }
});

test("selection auto-scrolls while held outside either edge and stops on reentry and release", async () => {
  const { model, write } = await create(20, 3);
  write(Array.from({ length: 30 }, (_, n) => `line${String(n)}\n`).join(""));
  const pointer = {
    type: "pointer",
    column: 2,
    button: 0,
    shift: false,
    alt: false,
    ctrl: false,
  } as const;
  const start = model.snapshot().top;
  model.input({ ...pointer, kind: "down", row: 1 });
  model.input({ ...pointer, kind: "move", row: -1 });
  const first = model.snapshot().top;
  expect(first).toBe(start - 1);
  await Bun.sleep(120);
  expect(model.snapshot().top).toBeLessThan(first);
  expect(model.snapshot().selection?.text).toContain(`line${String(start - 1)}`);
  model.input({ ...pointer, kind: "move", row: 1 });
  const reentered = model.snapshot().top;
  await Bun.sleep(120);
  expect(model.snapshot().top).toBe(reentered);
  model.input({ ...pointer, kind: "move", row: 3 });
  expect(model.snapshot().top).toBe(reentered + 1);
  await Bun.sleep(60);
  expect(model.snapshot().top).toBeGreaterThan(reentered + 1);
  model.input({ ...pointer, kind: "up", row: 3 });
  const released = model.snapshot().top;
  await Bun.sleep(120);
  expect(model.snapshot().top).toBe(released);
});

test("selection auto-scroll retires on cancel, blur and disposal", async () => {
  for (const end of ["cancel", "blur", "dispose", "unheld", "resize"] as const) {
    const { model, write, revisions } = await create(20, 3);
    write("line\n".repeat(30));
    const pointer = {
      type: "pointer",
      column: 0,
      button: 0,
      shift: false,
      alt: false,
      ctrl: false,
    } as const;
    model.input({ ...pointer, kind: "down", row: 1 });
    model.input({ ...pointer, kind: "move", row: -1 });
    if (end === "cancel") model.input({ ...pointer, kind: "cancel", row: -1 });
    else if (end === "blur") model.input({ type: "focus", focused: false });
    else if (end === "unheld") model.input({ ...pointer, kind: "move", row: -1, button: 3 });
    else if (end === "resize")
      model.input({ type: "resize", cols: 25, rows: 3, cellWidth: 8, cellHeight: 16 });
    else model.dispose();
    const before = revisions();
    await Bun.sleep(120);
    expect(revisions()).toBe(before);
  }
});

test("selection scrolling parks at history limits and stays out of alternate screens", async () => {
  const { model, write, revisions } = await create(20, 3);
  write("line\r\n".repeat(10));
  const pointer = {
    type: "pointer",
    column: 0,
    button: 0,
    shift: false,
    alt: false,
    ctrl: false,
  } as const;
  model.input({ ...pointer, kind: "down", row: 1 });
  model.input({ ...pointer, kind: "move", row: -100 });
  expect(model.snapshot().top).toBe(0);
  const parked = revisions();
  await Bun.sleep(120);
  expect(revisions()).toBe(parked);
  model.input({ ...pointer, kind: "move", row: 100 });
  expect(model.snapshot().top).toBe(model.snapshot().scrollback);
  const bottom = revisions();
  await Bun.sleep(120);
  expect(revisions()).toBe(bottom);
  write("\x1b[?1049h");
  model.input({ ...pointer, kind: "down", row: 1 });
  model.input({ ...pointer, kind: "move", row: -100 });
  const alternate = revisions();
  await Bun.sleep(120);
  expect(revisions()).toBe(alternate);
  expect(model.snapshot().top).toBe(0);
});
