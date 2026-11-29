import { describe, expect, test } from "bun:test";
import { createPanTrace, PAN_GAP_MS } from "./pan-trace.ts";

const draw = (kind: "reuse" | "rebuild", mainMs = 1) => ({
  kind,
  stages: { roads: mainMs },
  mainMs,
  features: kind === "rebuild" ? 10 : 0,
  vertices: kind === "rebuild" ? 100 : 0,
});
const paint = (paintMs: number, shift: boolean) => ({
  paintMs,
  ops: { line: paintMs },
  paths: 3,
  points: 50,
  built: shift ? 0 : 3,
  shift,
});

describe("pan-trace", () => {
  test("a pan's frames, rebuilds and answers are summarised; a gap starts a new pan", () => {
    let t = 0;
    const trace = createPanTrace(() => t);
    trace.draw("pan", 10, { ...draw("rebuild", 40), reason: "margin" });
    t = 5;
    trace.paint(paint(30, false));
    for (let i = 1; i <= 4; i++) {
      t = 5 + i * 20;
      trace.draw("pan", 10, draw("reuse", 0.1));
      trace.paint(paint(10, true));
    }
    trace.answer({ source: "street", roundTrip: 50, workerMs: 20, points: 9, held: true });
    // A streamed answer's redraw joins the pan.
    trace.draw("tile", 10, draw("rebuild", 30));
    t += PAN_GAP_MS + 1;
    trace.draw("pan", 10, draw("reuse"));
    const [first, second] = trace.pans();
    expect(first?.draws).toBe(6);
    expect(first?.rebuilds).toBe(2);
    expect(first?.reasons).toEqual({ margin: 1, "tile:": 1 });
    expect(first?.frames).toBe(5);
    expect(first?.frameP95).toBe(20);
    expect(first?.firstP95).toBe(30);
    expect(first?.shiftP95).toBe(10);
    expect(first?.answers).toBe(1);
    expect(first?.held).toBe(1);
    expect(first?.verticesMax).toBe(100);
    expect(first?.stages).toEqual({ roads: 35 });
    expect(second?.draws).toBe(1);
  });

  test("a zoom ends the pan; a draw that is not a pan starts none", () => {
    let t = 0;
    const trace = createPanTrace(() => t);
    trace.draw("tile", 8, draw("rebuild"));
    expect(trace.pans()).toEqual([]);
    trace.draw("pan", 8, draw("reuse"));
    t = 10;
    trace.draw("zoom", 9, draw("rebuild"));
    t = 20;
    trace.paint(paint(5, false));
    trace.draw("pan", 9, draw("reuse"));
    expect(trace.pans().map((p) => [p.zoom, p.draws, p.frames])).toEqual([
      [8, 1, 0],
      [9, 1, 0],
    ]);
  });
});
