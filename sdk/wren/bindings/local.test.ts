import { describe, expect, test } from "bun:test";
import { createVM } from "../index.ts";

async function run(source: string) {
  const out: string[] = [];
  const errors: string[] = [];
  const vm = await createVM({
    stdlib: true,
    write: (t) => out.push(t),
    onError: (_k, _m, line, message) => errors.push(`${line}: ${message}`),
  });
  try {
    await vm.interpret(source);
  } finally {
    vm.dispose();
  }
  return { out: out.join(""), errors };
}

describe("@wren-thread vm modules answer in the VM's thread", () => {
  test("a Paint is built, kept and read through LocalHost_.local", async () => {
    const { out, errors } = await run(`
import "gui/drawing" for Paint
import "std/color" for Color
var p = Paint.new().stroke(3).color(Color.danger).alpha(0.5)
System.print(p.isStroke())
System.print(p.getStrokeWidth())
System.print(p.getAlpha())
System.print(p.getColor())
var q = p.fill()
System.print(q.isStroke())
System.print(p.isStroke())
System.print(p.equals(Paint.new().stroke(3).color(Color.danger).alpha(0.5)))
`);
    expect(errors).toEqual([]);
    expect(out).toBe("true\n3\n0.5\ndanger\nfalse\ntrue\ntrue\n");
  });

  test("a bad argument aborts the fiber with Ensure's message", async () => {
    const { errors } = await run(`
import "gui/drawing" for Paint
Paint.new().stroke("wide")
`);
    expect(errors.join("\n")).toContain("width");
  });

  test("a painter with no surface in this thread says so", async () => {
    const { errors } = await run(`
import "gui/drawing" for Painter
var p = Painter
System.print(p)
`);
    expect(errors).toEqual([]);
  });
});

describe("the drawing vocabulary through the VM (a recording surface)", () => {
  test("paths, quads, gradients and filters reach the backend as their specs", async () => {
    const { registerSurface, unregisterSurface } =
      await import("../../platform/drawing/surfaces.ts");
    const seen: string[] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) =>
        seen.push(`${name} ${JSON.stringify(args)}`);
    const backend = new Proxy(
      {},
      { get: (_t, key) => (key === "measureText" ? () => 42 : record(String(key))) },
    );
    registerSurface(5, { begin: () => backend as never });
    try {
      const { out, errors } = await run(`
import "gui/drawing" for Painter, Paint, Path, Gradient, Bounds, Border, Corners, Dash, Blur, Shadow
import "std/color" for Color
var p = Painter.fromMap_({"width": 100, "height": 50, "density": 1, "surface": 5, "frame": 1})
var star = Path.new().moveTo(0, 0).lineTo(10, 0).lineTo(5, 8).close()
p.drawPath(star, Paint.new().stroke(2).pathEffect(Dash.new([4, 2])))
p.drawQuad(Bounds.new(1, 2, 30, 20), 4, Color.accent, Border.new(1, Color.danger))
p.drawQuad(Bounds.new(1, 2, 30, 20), Corners.new(1, 2, 3, 4), Gradient.sweep(5, 5, [Color.red, Color.blue]))
p.drawRect(0, 0, 1, 1, Paint.new().maskFilter(Blur.new(3)).imageFilter(Shadow.new(1, 1, 2, Color.black)))
System.print(p.measureText("hi"))
var copy = star.copy().lineTo(1, 1)
System.print(copy.isEmpty())
var fiber = Fiber.new { star.lineTo(2, 2) }
fiber.try()
System.print(fiber.error)
`);
      expect(errors).toEqual([]);
      expect(out).toContain("42\nfalse\nPath: this path has been drawn");
      expect(seen[0]).toStartWith(
        'drawPath [{"kind":"verbs","verbs":[0,0,0,1,10,0,1,5,8,5],"fill":"winding"}',
      );
      expect(seen[0]).toContain('"pathEffect":{"kind":"dash","intervals":[4,2],"phase":0}');
      expect(seen[1]).toContain("drawQuad [1,2,30,20,[4,4,4,4],{");
      expect(seen[1]).toContain('"color":"accent"');
      expect(seen[1]).toContain('"color":"danger"');
      expect(seen[2]).toContain("[1,2,3,4]");
      expect(seen[2]).toContain('"shader":{"kind":"sweep"');
      expect(seen[3]).toContain('"maskFilter":{"kind":"blur","sigma":3}');
      expect(seen[3]).toContain(
        '"imageFilter":{"kind":"shadow","dx":1,"dy":1,"sigma":2,"color":"#000000"',
      );
    } finally {
      unregisterSurface(5);
    }
  });

  test("a Path the program drops is released in its thread", async () => {
    const { bindLocal } = await import("./local.ts");
    const { GENERATED_LOCAL_BINDINGS } = await import("../generated/local.ts");
    const local = bindLocal(GENERATED_LOCAL_BINDINGS);
    let released = 0;
    const out: string[] = [];
    const { createMainVM } = await import("../main.ts");
    const { loadStdlibSource, loadStdlibModules } = await import("../stdlib.ts");
    const vm = await createMainVM(
      {
        write: (t) => out.push(t),
        onError: (...e) => out.push(`ERR ${e.join(" ")}`),
        call: async () => "",
        callBin: async () => new Uint8Array(0),
        local: (args) => local.call(args),
        releaseLocal: (id) => {
          released++;
          local.release(id);
        },
      },
      await loadStdlibSource(),
      undefined,
      undefined,
      await loadStdlibModules(),
    );
    try {
      await vm.interpret(`
import "gui/drawing" for Path
for (i in 0...200) Path.new().moveTo(i, i)
System.gc()
`);
      expect(out.filter((l) => l.startsWith("ERR"))).toEqual([]);
      expect(released).toBeGreaterThan(150);
    } finally {
      vm.dispose();
    }
  });
});

test("a bytes argument crosses a VM-thread call as raw bytes (Bitmap)", async () => {
  const header = [
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 1, 44, 0, 0, 0, 200,
  ];
  const { out, errors } = await run(`
import "gui/drawing" for Bitmap
var bytes = ""
for (b in ${JSON.stringify(header)}) bytes = bytes + String.fromByte(b)
var bmp = Bitmap.new(bytes)
System.print("%(bmp.width) x %(bmp.height)")
`);
  expect(errors).toEqual([]);
  expect(out).toBe("300 x 200\n");
});
