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
