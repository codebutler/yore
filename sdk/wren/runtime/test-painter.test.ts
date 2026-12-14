// A Canvas's drawing in a test run (gap A1 of the game-rewrite readiness
// plan): `TestRun.paint` and `TestRun.frame` run the form's Paint (and
// Update) handlers with a recording Painter and return what they drew.

import { describe, expect, test } from "bun:test";
import { addControl, setCode } from "./form-model.ts";
import { blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";
import { startProgramHost } from "./testing/program-host.ts";
import { createFakes } from "./testing/fakes.ts";
import { drawingBackend } from "../../platform/drawing/surfaces.ts";

/** The page's recording surfaces a program host registered (its ids start at
 *  1,000,000): those a far-future frame can begin on. */
function pageRecordingSurfaces(): number[] {
  const held: number[] = [];
  for (let id = 1_000_000; id < 1_000_500; id++) {
    try {
      drawingBackend(id, Number.MAX_SAFE_INTEGER);
      held.push(id);
    } catch {
      // Not registered on this thread.
    }
  }
  return held;
}

const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

/** Window1 with a 200×100 Canvas named canvas1, and the code given. */
function project(code: string): ProjectDoc {
  const p = blankProject();
  const placed = addControl(p.forms[0].doc, "Canvas", {
    rect: { x: 0, y: 0, width: 200, height: 100 },
    id: "c_1",
  });
  return replaceForm(p, "f_1", setCode(placed.doc, code));
}

const GAME = `import "gui/toolkit" for Window
import "gui/drawing" for Paint
import "std/color" for Color
class Window1 is Window {
  Window_Load() {
    _x = 10
    _kept = null
  }
  canvas1_Update(e) { _x = _x + 100 * e.elapsed }
  canvas1_Paint(e) {
    var p = e.painter
    _kept = p
    p.clear(Color.window)
    p.save()
    p.translate(1, 2)
    p.drawRect(_x, 20, 8, 8, Paint.new().color(Color.accent))
    p.restore()
    p.drawText("size %(p.width)x%(p.height)", 4, 90, Paint.new())
  }
  Window_Click() { _kept.drawCircle(0, 0, 1, Paint.new()) }
}
`;

describe("TestRun.paint / frame", () => {
  test("paint records each Painter call, with the canvas's size", async () => {
    const run = await startTestRun(project(GAME));
    const drawn = await run.paint("canvas1");
    expect(drawn.map((c) => c.op)).toEqual([
      "clear",
      "save",
      "translate",
      "drawRect",
      "restore",
      "drawText",
    ]);
    expect(drawn[0]).toEqual({ op: "clear", color: "window" });
    expect(drawn[3]).toMatchObject({ op: "drawRect", x: 10, y: 20, width: 8, height: 8 });
    expect(drawn[3]).toMatchObject({ paint: { color: "accent" } });
    expect(drawn[5]).toMatchObject({ op: "drawText", text: "size 200x100" });
    expect(run.vm.errors()).toEqual([]);
    await run.vm.dispose();
  });

  test("drawPixels takes a Pixels record whose data is a string of bytes", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {
  canvas1_Paint(e) {
    var data = ""
    for (b in [255, 0, 0, 255, 0, 0, 255, 255]) data = data + String.fromByte(b)
    e.painter.drawPixels({"width": 2, "height": 1, "data": data}, 3, 4)
  }
}
`),
    );
    const drawn = await run.paint("canvas1");
    expect(run.vm.errors()).toEqual([]);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toMatchObject({ op: "drawPixels", x: 3, y: 4, width: null, height: null });
    const pixels = (drawn[0] as { pixels: { width: number; height: number; data: Uint8Array } })
      .pixels;
    expect([pixels.width, pixels.height]).toEqual([2, 1]);
    expect(Array.from(pixels.data)).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    await run.vm.dispose();
  });

  test("frame runs Update with the elapsed time, then Paint", async () => {
    const run = await startTestRun(project(GAME));
    const drawn = await run.frame("canvas1", 0.5);
    expect(drawn.find((c) => c.op === "drawRect")).toMatchObject({ x: 60 });
    const next = await run.frame("canvas1", 0.25);
    expect(next.find((c) => c.op === "drawRect")).toMatchObject({ x: 85 });
    await run.vm.dispose();
  });

  test("a painter kept past its Paint event fails as it does on the desktop", async () => {
    const run = await startTestRun(project(GAME));
    await run.paint("canvas1");
    expect(await run.fire("Window", "Click")).not.toBe(0);
    expect(run.vm.errors()[0]?.message).toContain("frame has ended");
    await run.vm.dispose();
  });

  test("a Paint handler that fails is reported", async () => {
    const run = await startTestRun(
      project(`import "gui/toolkit" for Window
class Window1 is Window {
  canvas1_Paint(e) { e.painter.nope() }
}
`),
    );
    {
      expect(run.paint("canvas1")).rejects.toThrow(/nope/);
      await Promise.resolve();
    }
    await run.vm.dispose();
  });
});

describe("paint on a worker program VM", () => {
  test("the worker's own recording surface: what Paint drew, and a kept painter fails", async () => {
    const host = await startProgramHost(wireByName(project(GAME)), {
      fakes: createFakes(),
      thread: "worker",
    });
    try {
      const drawn = await host.paint("canvas1");
      expect(drawn.map((c) => c.op)).toEqual([
        "clear",
        "save",
        "translate",
        "drawRect",
        "restore",
        "drawText",
      ]);
      expect(drawn[3]).toMatchObject({ op: "drawRect", x: 10, y: 20, width: 8, height: 8 });
      expect(drawn[5]).toMatchObject({ op: "drawText", text: "size 200x100" });
      expect(await host.paintSized("canvas1")).toMatchObject({ width: 200, height: 100 });
      expect(await host.fire("Window", "Click")).not.toBe(0);
      expect(
        host.vm
          .errors()
          .map((e) => e.message)
          .join("\n"),
      ).toContain("frame has ended");
    } finally {
      await host.dispose();
    }
  });

  test("a page-side program's recording surfaces leave the page's registry when it ends", async () => {
    const before = pageRecordingSurfaces();
    const host = await startProgramHost(wireByName(project(GAME)), { fakes: createFakes() });
    await host.paint("canvas1");
    expect(pageRecordingSurfaces().length).toBe(before.length + 1);
    await host.dispose();
    expect(pageRecordingSurfaces()).toEqual(before);
  });
});
