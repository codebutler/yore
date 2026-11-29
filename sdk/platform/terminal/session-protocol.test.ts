import { expect, test } from "bun:test";
import { createTerminalProtocol, createProtocolWriter } from "./term-protocol.ts";
import { createPromptMarks } from "./term-marks.ts";
import { Ghostty } from "../../../vendor/ghostty/ghostty.mjs";

const bytes = (text: string) => new TextEncoder().encode(text);
function session() {
  const events: unknown[] = [];
  let line: number | null = 0;
  const protocol = createTerminalProtocol({
    title: (text) => events.push(["title", text]),
    cwd: (path) => events.push(["cwd", path]),
    clipboard: (text) => events.push(["clipboard", text]),
    notify: (notification) => events.push(["notify", notification]),
    bell: () => events.push(["bell"]),
    prompt: () => (line === null ? null : { line }),
  });
  return {
    protocol,
    events,
    position: (value: number | null) => {
      line = value;
    },
  };
}

test("shared host protocol delivers each event once and denies clipboard reads", () => {
  const s = session();
  const write = createProtocolWriter(() => {}, s.protocol);
  const data = bytes(
    "\x1b]2;café\x07\x1b]7;file:///Home/My%20Files\x1b\\\x1b]52;c;aGk=\x07\x1b]52;c;?\x07\x1b]9;done\x07\x1b]777;notify;Build;ok\x07\x07",
  );
  // Every byte is a transport chunk, including UTF-8 and ESC/ST boundaries.
  for (const byte of data) write(new Uint8Array([byte]));
  expect(s.events).toEqual([
    ["title", "café"],
    ["cwd", "/Home/My Files"],
    ["clipboard", "hi"],
    ["notify", { body: "done" }],
    ["notify", { title: "Build", body: "ok" }],
    ["bell"],
  ]);
});

test("notification assembly and marks are session-local; alternate prompts are ignored", () => {
  const a = session(),
    b = session();
  a.protocol.osc("99", "i=x:p=title:d=0;Build");
  b.protocol.osc("99", "i=x:p=body;Other");
  a.protocol.osc("99", "i=x:p=body;Done");
  expect(a.events).toEqual([["notify", { title: "Build", body: "Done" }]]);
  expect(b.events).toEqual([["notify", { title: undefined, body: "Other" }]]);
  a.position(4);
  a.protocol.osc("133", "A");
  a.protocol.osc("133", "C");
  a.protocol.osc("133", "D;7");
  a.position(null);
  a.protocol.osc("133", "A");
  expect(a.protocol.marks.list()).toEqual([{ line: 4, running: false, exit: 7 }]);
  expect(b.protocol.marks.list()).toEqual([]);
});

test("shared marks accept tracked reflow and trim without exposing mutable records", () => {
  const marks = createPromptMarks();
  const first = marks.prompt(4),
    second = marks.prompt(8);
  marks.commandStart();
  let changes = 0;
  marks.onChange(() => changes++);
  marks.relocate([
    { id: first, line: null },
    { id: second, line: 2 },
  ]);
  expect(changes).toBe(1);
  expect(marks.list()).toEqual([{ line: 2, exit: undefined, running: true }]);
  Object.assign(marks.list()[0], { line: 900 });
  expect(marks.list()[0].line).toBe(2);
  marks.prompt(2);
  expect(marks.ids()).toHaveLength(1);
  marks.relocate([{ id: second, line: 100 }]);
  expect(marks.list()[0].line).toBe(2);
});

test("real Ghostty VT prompt positions are identical for batched and split writes", async () => {
  const wasm = await WebAssembly.compile(
    await Bun.file(
      new URL("../../../vendor/ghostty/ghostty-vt.wasm", import.meta.url),
    ).arrayBuffer(),
  );
  const data = bytes(
    "\x1b]133;A\x07first\r\n\x1b]133;C\x07output\r\n\x1b]133;D;3\x07\x1b]133;A\x1b\\second\r\nmore\r\n",
  );
  const results = [];
  for (const chunkSize of [data.length, 1, 7]) {
    const term = new Ghostty(await WebAssembly.instantiate(wasm, {})).createTerminal(40, 12, {
      scrollbackLimit: 2000,
    });
    try {
      const protocol = createTerminalProtocol({
        title() {},
        cwd() {},
        clipboard() {},
        notify() {},
        bell() {},
        prompt: () => ({ line: term.getCursor().y }),
      });
      const write = createProtocolWriter((part) => {
        term.write(part);
      }, protocol);
      for (let i = 0; i < data.length; i += chunkSize) write(data.subarray(i, i + chunkSize));
      results.push(protocol.marks.list());
    } finally {
      term.free();
    }
  }
  for (const marks of results)
    expect(marks).toEqual([
      { line: 0, exit: 3, running: false },
      { line: 2, exit: undefined, running: false },
    ]);
});
