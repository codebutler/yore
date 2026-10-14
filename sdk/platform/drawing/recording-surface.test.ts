import { expect, test } from "bun:test";
import { RecordingSurface, replayCommands } from "./recording-surface.ts";
import type { PaintSpec } from "./surfaces.ts";

const paint = (color: string): PaintSpec => ({
  color,
  alpha: 1,
  mode: "fill",
  strokeWidth: 1,
  cap: "butt",
  join: "miter",
  miter: 4,
  antialias: true,
  blend: "sourceOver",
  shader: null,
  pathEffect: null,
  maskFilter: null,
  imageFilter: null,
});

test("replaying a recorded frame onto a backend makes the same calls in order", () => {
  const first = new RecordingSurface();
  const a = first.begin(1);
  a.clear("window");
  a.save();
  a.translate(1, 2);
  a.drawRect(10, 20, 8, 8, paint("accent"));
  a.drawCircle(5, 5, 3, paint("#102030"));
  a.drawText("hi", 4, 90, paint("text"), {
    name: "",
    size: 16,
    bold: false,
    italic: false,
    underline: false,
  });
  a.clipRect(0, 0, 20, 20, false);
  a.restore();
  const recorded = first.end(1);
  const second = new RecordingSurface();
  replayCommands(second.begin(1), recorded);
  expect(second.end(1)).toEqual(recorded);
});

test("a frame recorded with image bytes replays its images", () => {
  const first = new RecordingSurface({ images: "bytes" });
  first.begin(1).drawImage(new Uint8Array([1, 2, 3]), 0, 0, 4, 4, null);
  const recorded = first.end(1);
  const second = new RecordingSurface({ images: "bytes" });
  replayCommands(second.begin(1), recorded);
  const replayed = second.end(1);
  expect(replayed).toEqual(recorded);
  expect(replayed[0]).toMatchObject({ op: "drawImage", bytes: 3 });
});

test("an image recorded as a byte count alone cannot be replayed and is skipped", () => {
  const first = new RecordingSurface();
  first.begin(1).drawImage(new Uint8Array([1, 2, 3]), 0, 0, 4, 4, null);
  const second = new RecordingSurface();
  replayCommands(second.begin(1), first.end(1));
  expect(second.end(1)).toEqual([]);
});
