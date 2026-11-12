// Inlay hints: parameter names at calls into known signatures, and the
// class of a `var` when the service is sure of it — with everything the
// line already says left out. Wrench's samples are apps/wrench/semantic.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { createWrenLanguageService } from "./service.ts";
import type { InlayHintOptions } from "./types.ts";

const ROOT = join(import.meta.dir, "../../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary((path) => Bun.file(join(ROOT, path)).text(), {});
});

const BOTH: InlayHintOptions = { parameters: true, types: true };

/** Each hint drawn into its line: `var when: Date = …`. */
function drawn(source: string, options: InlayHintOptions = BOTH): string[] {
  const svc = createWrenLanguageService({
    library: () => library,
    provider: { units: () => [{ id: "u", source }] },
  });
  const lines = source.split("\n");
  const byLine = new Map<number, { col: number; label: string; kind: string }[]>();
  for (const h of svc.inlayHints("u", options)) {
    const list = byLine.get(h.line) ?? [];
    list.push(h);
    byLine.set(h.line, list);
  }
  return [...byLine].map(([line, hints]) => {
    let text = lines[line - 1]!;
    for (const h of [...hints].sort((a, b) => b.col - a.col))
      text =
        text.slice(0, h.col - 1) +
        (h.kind === "parameter" ? `‹${h.label} ›` : `‹${h.label}›`) +
        text.slice(h.col - 1);
    return text.trim();
  });
}

const CLASSES = `class Rect {
  construct new(x, y, width, height) {}
  static square(size, filled) { Rect.new(0, 0, size, size) }
  move(dx, dy) {}
  show(visible) {}
  resize(width) {}
}
`;

describe("parameter names", () => {
  test("at a call into a user method, before each argument", () => {
    expect(drawn(`${CLASSES}var r = Rect.new(10, 20, 30, 40)\nr.move(5, -5)\n`)).toEqual([
      "static square(size, filled) { Rect.new(‹x: ›0, ‹y: ›0, ‹width: ›size, ‹height: ›size) }",
      "var r = Rect.new(‹x: ›10, ‹y: ›20, ‹width: ›30, ‹height: ›40)",
      "r.move(‹dx: ›5, ‹dy: ›-5)",
    ]);
  });

  test("not where the argument already says it", () => {
    const source = `${CLASSES}class Box {
  construct new() { _width = 3 }
  size(x, y, width, height) {
    var p = {"height": 1}
    Rect.new(x, y, _width, p["height"])
  }
}
`;
    expect(drawn(source)).toEqual([
      "static square(size, filled) { Rect.new(‹x: ›0, ‹y: ›0, ‹width: ›size, ‹height: ›size) }",
    ]);
  });

  test("a one-argument call only for a bare flag or number", () => {
    const source = `${CLASSES}var r = Rect.new(1, 2, 3, 4)
r.show(true)
r.show(r)
r.resize(12)
r.resize("12")
`;
    expect(drawn(source, { parameters: true, types: false }).slice(2)).toEqual([
      "r.show(‹visible: ›true)",
      "r.resize(‹width: ›12)",
    ]);
  });

  test("into the library: a generated binding's names, a core page's", () => {
    const source = `import "system/timer" for Timers
var t = Timers.every(500) { System.print("tick") }
var xs = List.filled(3, 0)
xs.insert(0, 9)
`;
    expect(drawn(source, { parameters: true, types: false })).toEqual([
      'var t = Timers.every(‹ms: ›500) { System.print("tick") }',
      "var xs = List.filled(‹size: ›3, ‹element: ›0)",
      "xs.insert(‹index: ›0, ‹item: ›9)",
    ]);
  });

  test("never through a receiver whose class could change", () => {
    const source = `${CLASSES}var r = Rect.new(1, 2, 3, 4)
r = 12
r.move(1, 2)
`;
    expect(drawn(source, { parameters: true, types: false }).at(-1)).toBe(
      "var r = Rect.new(‹x: ›1, ‹y: ›2, ‹width: ›3, ‹height: ›4)",
    );
  });
});

describe("inferred types", () => {
  test("a var whose class the line does not spell", () => {
    const source = `import "std/time" for Date
var when = Date.now()
var text = "hello"
var n = 12
var parts = text.split(" ")
for (p in parts) System.print(p)
for (i in 0...3) System.print(i)
`;
    expect(drawn(source, { parameters: false, types: true })).toEqual([
      "var when‹: Date› = Date.now()",
      // core.wren says what split gives: a List of Strings.
      'var parts‹: List(of String)› = text.split(" ")',
      "for (p‹: String› in parts) System.print(p)",
    ]);
  });

  test("not a constructor call, and not a var assigned twice", () => {
    // `square` declares a Rect, so `s` is one; `q` is reassigned.
    const source = `${CLASSES.replace("square(size, filled) {", "square(size, filled) as Rect {")}var r = Rect.new(1, 2, 3, 4)
var s = Rect.square(3, true)
var q = Rect.square(4, false)
q = null
`;
    expect(drawn(source, { parameters: false, types: true })).toEqual([
      "var s‹: Rect› = Rect.square(3, true)",
    ]);
  });

  test("a declared result or a one-line body types what it returns; a block body does not", () => {
    const source = `class Rect {
  construct new() {}
  static unit() as Rect { Rect.new() }
  static guess() { Rect.new() }
  static later() {
    return Rect.new()
  }
}
var u = Rect.unit()
var g = Rect.guess()
var l = Rect.later()
`;
    expect(drawn(source, { parameters: false, types: true })).toEqual([
      "var u‹: Rect› = Rect.unit()",
      "var g‹: Rect› = Rect.guess()",
    ]);
  });
});

test("nothing asked, nothing drawn", () => {
  expect(
    drawn(`${CLASSES}var r = Rect.new(1, 2, 3, 4)\n`, { parameters: false, types: false }),
  ).toEqual([]);
});

test("a call still being typed gives no hint and no error", () => {
  const lines = drawn(`${CLASSES}var r = Rect.new(1, 2`);
  expect(lines.some((l) => l.startsWith("var r"))).toBe(false);
});
