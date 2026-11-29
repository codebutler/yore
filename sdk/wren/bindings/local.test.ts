import { fixturePromise } from "../../std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
import { createVM } from "../index.ts";
import { createMainVM } from "../main.ts";
import { loadStdlibModules, loadStdlibSource } from "../stdlib.ts";
import { GENERATED_LOCAL_MODULES } from "../generated/local.ts";
import { localLoader, type LocalLoader, type LocalModules } from "../local-loader.ts";

/** A main-thread VM over its own local loader, so a test can see what it
 *  loaded (createVM keeps its loader to itself). */
async function loaderVM(
  opts: {
    modules?: LocalModules;
    releaseLocal?: (local: LocalLoader, id: number) => void;
  } = {},
) {
  const out: string[] = [];
  const local = localLoader(opts.modules ?? GENERATED_LOCAL_MODULES);
  const vm = await createMainVM(
    {
      write: (t) => out.push(t),
      onError: (...e) => out.push(`ERR ${e.join(" ")}`),
      call: () => fixturePromise(() => ""),
      callBin: () => fixturePromise(() => new Uint8Array(0)),
      local: (args) => local.call(args),
      localBinary: (wire) => local.binary(wire),
      releaseLocal: (id) => {
        if (opts.releaseLocal) opts.releaseLocal(local, id);
        else local.release(id);
      },
      loadLocal: (module) => local.load(module),
    },
    await loadStdlibSource(),
    undefined,
    undefined,
    await loadStdlibModules(),
  );
  return { vm, out, local };
}

async function run(source: string) {
  const out: string[] = [];
  const errors: string[] = [];
  const vm = await createVM({
    stdlib: true,
    write: (t) => out.push(t),
    onError: (_k, _m, line, message) => errors.push(`${String(line)}: ${message}`),
  });
  try {
    await vm.interpret(source);
  } finally {
    await vm.dispose();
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
    let released = 0;
    const { vm, out } = await loaderVM({
      releaseLocal: (local, id) => {
        released++;
        local.release(id);
      },
    });
    try {
      await vm.interpret(`
import "gui/drawing" for Path
for (i in 0...200) Path.new().moveTo(i, i)
System.gc()
`);
      expect(out.filter((l) => l.startsWith("ERR"))).toEqual([]);
      expect(released).toBeGreaterThan(150);
    } finally {
      await vm.dispose();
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

describe("VM-thread modules load on their first call", () => {
  test("a program that uses none loads none; each loads when first called", async () => {
    const { vm, out, local } = await loaderVM();
    try {
      await vm.interpret(`
import "gui/toolkit" for Text
import "gui/pictures" for Canvas
import "gui/drawing" for Paint
import "std/color" for Color
System.print("no calls yet")
`);
      expect(local.loaded()).toEqual([]);
      await vm.interpret(`
import "std/color" for Color
System.print(Color.accent)
`);
      expect(local.loaded()).toEqual(["std/color"]);
      await vm.interpret(`
import "gui/drawing" for Paint
import "std/color" for Color
System.print(Paint.new().color(Color.danger).getColor())
`);
      expect([...local.loaded()].sort()).toEqual(["gui/drawing", "std/color"]);
      expect(out.filter((l) => l.startsWith("ERR"))).toEqual([]);
      expect(out.join("")).toBe("no calls yet\naccent\ndanger\n");
    } finally {
      await vm.dispose();
    }
  });

  test("the first call inside a method, a block and a nested call all load", async () => {
    const { vm, out, local } = await loaderVM();
    try {
      await vm.interpret(`
import "gui/drawing" for Paint, Bounds
import "std/color" for Color
class Pen {
  static make(c) { [1, 2].map {|w| Paint.new().stroke(w).color(c) }.toList }
}
var pens = Pen.make(Color.accent)
System.print(pens[1].getStrokeWidth())
System.print(Bounds.new(0, 0, 10, 10).inset(2).width)
`);
      expect(out.filter((l) => l.startsWith("ERR"))).toEqual([]);
      expect(out.join("")).toBe("2\n6\n");
      expect([...local.loaded()].sort()).toEqual(["gui/drawing", "std/color"]);
    } finally {
      await vm.dispose();
    }
  });

  test("a module that fails to load aborts the calling fiber with why", async () => {
    const { vm, out } = await loaderVM({
      modules: {
        ...GENERATED_LOCAL_MODULES,
        "std/color": () => Promise.reject(new Error("no network")),
      },
    });
    try {
      await vm.interpret(`
import "std/color" for Color
var f = Fiber.new { Color.accent }
f.try()
System.print(f.error)
System.print("still running")
`);
      expect(out.join("")).toContain("std/color could not be loaded: no network");
      expect(out.join("")).toContain("still running");
    } finally {
      await vm.dispose();
    }
  });

  test("a worker VM draws a paint (the worker loads on first call too)", async () => {
    const out: string[] = [];
    const vm = await createVM({ stdlib: true, thread: "worker", write: (t) => out.push(t) });
    try {
      await vm.interpret(`
import "gui/drawing" for Paint
import "std/color" for Color
System.print(Paint.new().stroke(2).color(Color.accent).getStrokeWidth())
`);
      expect(out.join("")).toBe("2\n");
    } finally {
      await vm.dispose();
    }
  });
});
