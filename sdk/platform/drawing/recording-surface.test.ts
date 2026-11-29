import { expect, test } from "bun:test";
import { RecordingSurface, replayCommands } from "./recording-surface.ts";
import {
  replayPicture,
  type DrawingBackend,
  type PaintSpec,
  type PathSpec,
  type PictureCommand,
} from "./surfaces.ts";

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

test("replaying a frame with every op makes the same calls in order", () => {
  const font = { name: "", size: 16, bold: false, italic: false, underline: false };
  const path = { kind: "verbs", verbs: [0, 1, 2, 3], fill: "winding" } as const;
  const radii = [1, 2, 3, 4] as const;
  const first = new RecordingSurface({ images: "bytes" });
  const a = first.begin(1);
  a.clear("window");
  a.drawPaint(paint("fill"));
  a.drawRect(10, 20, 8, 9, paint("accent"));
  a.drawOval(1, 2, 3, 4, paint("accent"));
  a.drawRRect(1, 2, 3, 4, radii, paint("accent"));
  a.drawArc(1, 2, 3, 4, 10, 90, true, paint("accent"));
  a.drawCircle(5, 6, 3, paint("#102030"));
  a.drawLine(1, 2, 3, 4, paint("text"));
  a.drawPoints("polygon", [1, 2, 3, 4, 5, 6], paint("text"));
  a.drawPath(path, paint("text"));
  a.drawQuad(1, 2, 3, 4, radii, paint("fill"), { width: 2, paint: paint("border") });
  a.drawImage(new Uint8Array([9, 8, 7]), 5, 6, 7, 8, paint("img"));
  a.drawText("hi", 4, 90, paint("text"), font);
  a.save();
  a.saveLayer(paint("layer"));
  a.translate(1, 2);
  a.rotate(30);
  a.scale(2, 3);
  a.skew(0.5, 0.25);
  a.concat(1, 2, 3, 4, 5, 6);
  a.clipRect(0, 0, 20, 21, true);
  a.clipRRect(0, 0, 20, 21, radii);
  a.clipPath(path, true);
  a.restore();
  a.restore();
  const recorded = first.end(1);
  expect(new Set(recorded.map((c) => c.op)).size).toBe(24);
  const second = new RecordingSurface({ images: "bytes" });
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

test("picture replay preserves method lookup order, receiver and optional argument count", () => {
  const surface = new RecordingSurface();
  const backend = surface.begin(1);
  const calls: string[] = [];
  const path: PathSpec = { kind: "verbs", verbs: [0, 1, 2], fill: "winding" };
  const failure = new Error("clip failed");
  Object.defineProperty(backend, "clipPath", {
    get() {
      calls.push("method");
      return function (this: DrawingBackend, ...args: Parameters<DrawingBackend["clipPath"]>) {
        expect(this).toBe(backend);
        expect(args[0]).toBe(path);
        calls.push(String(args.length));
        if (args[2] === "stop") throw failure;
      };
    },
  });
  const command = (args: Parameters<DrawingBackend["clipPath"]>): PictureCommand => ({
    get op(): "clipPath" {
      calls.push("op");
      return "clipPath";
    },
    get args() {
      calls.push("args");
      return args;
    },
  });
  let caught: unknown;
  try {
    replayPicture(backend, [
      command([path, false]),
      command([path, true, undefined]),
      command([path, true, "stop"]),
      command([path, false]),
    ]);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(calls).toEqual([
    "op",
    "method",
    "args",
    "2",
    "op",
    "method",
    "args",
    "3",
    "op",
    "method",
    "args",
    "3",
  ]);
});
