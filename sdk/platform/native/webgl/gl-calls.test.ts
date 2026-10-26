import { describe, expect, test } from "bun:test";
import { glContextCalls } from "./gl-calls.ts";

describe("glContextCalls", () => {
  test("lists each called GLctx method once, sorted; a bare property is no call", () => {
    expect(
      glContextCalls("GLctx.bindSampler(a);GLctx.bindSampler(b);GLctx['x'];GLctx.drawArrays(0)"),
    ).toEqual(["bindSampler", "drawArrays"]);
  });

  test("counts bracketed calls, ctx helpers and genObject factories", () => {
    const glue = [
      'GLctx["clear"](mask)',
      "var f=ctx=>!!(ctx.ext=ctx.getExtension('X'))",
      'GL.genObject(n,ids,"createSampler",GL.samplers)',
      "GLctx.currentProgram=program",
    ].join(";");
    expect(glContextCalls(glue)).toEqual(["clear", "createSampler", "getExtension"]);
  });

  test("skips calls on extension objects and on other names ending in ctx", () => {
    const glue =
      "GLctx.disjointTimerQueryExt.queryCounterEXT(q);GLctx.dibvbi.drawX(1);canvasCtx.fillRect(0);this.ctx.stroke()";
    expect(glContextCalls(glue)).toEqual([]);
  });
});
