import { expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { Y } from "../../vendor/yjs/yjs.mjs";
import { Canvas } from "../../sdk/gui/toolkit.ts";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { canvasDrawing, claimCanvasDrawing } from "../../sdk/gui/canvas-surface.ts";
import { executeCanvasDrawing } from "../../sdk/platform/renderer/canvas-drawing.ts";
import type { CanvasPixels } from "../../sdk/gui/toolkit.ts";
import {
  boardSteps,
  createSharedBoard,
  strokeOf,
  strokesIn,
  type SharedBoardOptions,
} from "./shared-board.ts";
import {
  encodeBrushSurface,
  fillBrushSurface,
  pickBrushColor,
  readBrushPixels,
  type StrokeEnvelope,
} from "./strokes.ts";

const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});

const WIDTH = 40;
const HEIGHT = 30;

/** Somebody's window in a session. Of two strokes made at once, the one of the
 *  lower number is first in the list. Pieces after the first wait for `turns`. */
function person(
  id: number,
  options: Partial<Pick<SharedBoardOptions, "now" | "keptBytes" | "resize">> = {},
) {
  const surface = requiredFixtureValue(kit.MakeSurface(WIDTH, HEIGHT), "a surface for the board");
  const canvas = claimCanvasDrawing(new Canvas().backing(WIDTH, HEIGHT));
  const renderer = new RecordingRenderer();
  let drawn = 0;
  renderer.command = (_tree, command) => {
    if (command.type !== "canvas-surface") throw new Error("Unexpected command");
    if (command.action.type === "draw") drawn++;
    return executeCanvasDrawing(kit, surface, command.action, () => {});
  };
  canvas.mount(renderer, "brush");
  const picture = canvasDrawing(canvas);
  fillBrushSurface(picture, "#ffffff");
  const doc = new Y.Doc();
  doc.clientID = id;
  const list = doc.getArray<StrokeEnvelope>("strokes");
  const turns: (() => void)[] = [];
  let whole = 0;
  const board = createSharedBoard({
    strokes: () => strokesIn(list.toArray()),
    board: () => picture,
    resize: () => false,
    empty: (part) => {
      fillBrushSurface(part, "#ffffff");
    },
    onWhole: () => {
      whole++;
    },
    later: (work) => {
      turns.push(work);
    },
    now: () => 0,
    ...options,
  });
  list.observe(() => {
    board.update();
  });
  return {
    board,
    doc,
    list,
    picture,
    turns,
    whole: () => whole,
    drawn: () => drawn,
    draw: (stroke: StrokeEnvelope) => {
      list.push([strokeOf(String(doc.clientID), stroke, strokesIn(list.toArray()))]);
    },
    at: (x: number, y: number) => pickBrushColor(picture, x, y),
    pixels: (): CanvasPixels => readBrushPixels(picture),
    dispose() {
      board.stop();
      canvas.dispose();
      surface.dispose();
      doc.destroy();
    },
  };
}

type Person = ReturnType<typeof person>;

/** Both hear of what the other drew. */
function meet(one: Person, other: Person): void {
  const [ofOne, ofOther] = [one, other].map(({ doc }) => Y.encodeStateAsUpdate(doc));
  Y.applyUpdate(one.doc, requiredFixtureValue(ofOther, "what the other drew"));
  Y.applyUpdate(other.doc, requiredFixtureValue(ofOne, "what one drew"));
}

function together(run: (one: Person, other: Person) => void): void {
  const one = person(1);
  const other = person(2);
  try {
    run(one, other);
  } finally {
    one.dispose();
    other.dispose();
  }
}

let made = 0;
const line = (color: string, y: number, x = 2): StrokeEnvelope => ({
  strokeId: String(++made),
  tool: "line",
  color,
  size: 3,
  start: { x, y },
  end: { x: 36, y },
});
const down = (color: string, x: number): StrokeEnvelope => ({
  ...line(color, 0),
  start: { x, y: 2 },
  end: { x, y: 27 },
});
const clear = (color: string): StrokeEnvelope => ({ ...line(color, 0), tool: "clear" });
const fill = (color: string, x: number, y: number): StrokeEnvelope => ({
  strokeId: String(++made),
  tool: "fill",
  color,
  size: 1,
  point: { x, y },
});

const RED = "#aa0000";
const BLUE = "#0000aa";
const GREEN = "#00aa00";
const GREY = "#dddddd";

test("two who draw across each other at once see the same on top", () => {
  together((one, other) => {
    one.draw(line(RED, 10));
    other.draw(down(BLUE, 20));
    meet(one, other);
    expect(one.pixels()).toEqual(other.pixels());
    expect(one.at(5, 10)).toBe(RED);
    expect(one.at(20, 20)).toBe(BLUE);
  });
});

test("a fill made while the other draws a line ends the same with both", () => {
  together((one, other) => {
    one.draw(line(RED, 10, 0));
    meet(one, other);
    one.draw({ ...line(RED, 20, 0), end: { x: 39, y: 20 } });
    other.draw(fill(GREEN, 5, 25));
    meet(one, other);
    expect(one.pixels()).toEqual(other.pixels());
    one.draw(fill(BLUE, 5, 2));
    other.draw(line(GREY, 25));
    meet(one, other);
    expect(one.pixels()).toEqual(other.pixels());
  });
});

test("Clear takes away what its maker had seen, and nothing else", () => {
  // Whoever comes first in the list: both ways round.
  for (const isOther of [false, true])
    together((one, other) => {
      const [clearing, drawing] = isOther ? [other, one] : [one, other];
      one.draw(line(RED, 5));
      other.draw(line(RED, 25));
      meet(one, other);
      clearing.draw(clear(GREY));
      drawing.draw(line(BLUE, 15));
      meet(one, other);
      expect(one.pixels()).toEqual(other.pixels());
      for (const { at } of [one, other]) {
        expect(at(20, 5)).toBe(GREY);
        expect(at(20, 25)).toBe(GREY);
        expect(at(20, 15)).toBe(BLUE);
      }
      // The next Clear has seen it.
      drawing.draw(clear(GREEN));
      meet(one, other);
      for (const { at } of [one, other]) expect(at(20, 15)).toBe(GREEN);
    });
});

test("two who clear at once leave one background", () => {
  together((one, other) => {
    one.draw(line(RED, 5));
    meet(one, other);
    one.draw(clear(GREY));
    other.draw(clear(GREEN));
    meet(one, other);
    expect(one.pixels()).toEqual(other.pixels());
    expect([GREY, GREEN]).toContain(one.at(20, 5));
  });
});

test("a fill the other had not seen goes with Clear, not over the whole board", () => {
  const steps = boardSteps([
    { ...line(RED, 5), writer: "a" },
    { ...fill(GREEN, 5, 2), writer: "b" },
    { ...line(BLUE, 9), writer: "b" },
    { ...clear(GREY), writer: "a", seen: [["a", 1]] },
  ]);
  expect(steps.map(({ tool, color }) => [tool, color])).toEqual([
    ["clear", GREY],
    ["line", BLUE],
  ]);
});

test("Clear of an older version, or one that says nonsense, takes all before it", () => {
  for (const seen of [undefined, null, 4, { b: 0 }, [["b", "many"]]]) {
    const steps = boardSteps([
      { ...line(RED, 5), fromPubkey: "b" },
      { ...clear(GREY), fromPubkey: "a", seen } as unknown as StrokeEnvelope,
      { ...line(BLUE, 9), fromPubkey: "b" },
    ]);
    expect(steps.map(({ tool }) => tool)).toEqual(["clear", "line"]);
  }
});

test("a stroke of an older version stays when Clear had not seen it", () => {
  const seenLine = { ...line(RED, 5), fromPubkey: "b" };
  const cleared = strokeOf("7", clear(GREY), [seenLine]);
  const steps = boardSteps([seenLine, { ...line(BLUE, 9), fromPubkey: "b" }, cleared]);
  expect(steps.map(({ color }) => color)).toEqual([GREY, BLUE]);
});

test("the old picture stays until the new one, made in pieces, is whole", () => {
  // Every look at the clock is a long time: one stroke in a piece.
  let time = 0;
  const one = person(2, { now: () => (time += 1000) });
  const other = person(1);
  try {
    for (const y of [5, 10, 15]) one.draw(line(RED, y));
    other.draw(down(BLUE, 20));
    const before = one.pixels();
    meet(one, other);
    let pieces = 1;
    while (one.turns.length) {
      expect(one.pixels()).toEqual(before);
      for (const turn of one.turns.splice(0)) turn();
      pieces++;
    }
    expect(pieces).toBe(4);
    expect(one.pixels()).not.toEqual(before);
    expect(one.pixels()).toEqual(other.pixels());
  } finally {
    one.dispose();
    other.dispose();
  }
});

test("what is drawn while a picture is being made is in it, and a save does not wait", () => {
  let time = 0;
  const one = person(2, { now: () => (time += 1000) });
  const other = person(1);
  try {
    for (const y of [5, 10, 15, 20]) other.draw(line(RED, y));
    Y.applyUpdate(one.doc, Y.encodeStateAsUpdate(other.doc));
    expect(one.turns.length).toBe(1);
    one.draw(line(BLUE, 25));
    other.draw(line(GREEN, 2));
    meet(one, other);
    expect(one.whole()).toBe(0);
    one.board.finish();
    expect(one.whole()).toBe(1);
    expect(one.pixels()).toEqual(other.pixels());
    // The turn that was still to come changes nothing.
    for (const turn of one.turns.splice(0)) turn();
    expect(one.pixels()).toEqual(other.pixels());
    one.draw(line(GREY, 12));
    expect(one.at(20, 12)).toBe(GREY);
  } finally {
    one.dispose();
    other.dispose();
  }
});

test("going back draws only what comes after, and keeps within its memory", () => {
  const picture = WIDTH * HEIGHT * 4;
  const one = person(2, { keptBytes: picture * 6 });
  const other = person(1);
  try {
    for (let index = 0; index < 200; index++) one.draw(line(index % 2 ? RED : BLUE, index % 30));
    meet(one, other);
    // Both draw on from the same list.
    other.draw(down(GREEN, 20));
    for (let index = 0; index < 3; index++) one.draw(line(GREY, index * 9));
    const before = one.drawn();
    meet(one, other);
    expect(one.drawn() - before).toBeLessThan(20);
    expect(one.pixels()).toEqual(other.pixels());
  } finally {
    one.dispose();
    other.dispose();
  }
});

test("a stroke older than all that is kept is drawn from the start of the list", () => {
  const one = person(2, { keptBytes: 1 });
  const other = person(1);
  try {
    other.draw(down(GREEN, 20));
    for (let index = 0; index < 50; index++) one.draw(line(index % 2 ? RED : BLUE, index % 30));
    meet(one, other);
    expect(one.pixels()).toEqual(other.pixels());
  } finally {
    one.dispose();
    other.dispose();
  }
});

test("the host's own picture is not drawn again, and is what the guest gets", () => {
  together((host, guest) => {
    fillBrushSurface(host.picture, GREY);
    const image = {
      ...line(GREY, 0),
      tool: "image",
      dataURL: encodeBrushSurface(host.picture),
      end: { x: WIDTH, y: HEIGHT },
    };
    const before = host.drawn();
    host.board.isShown(image);
    host.list.push([image]);
    expect(host.drawn()).toBe(before);
    meet(host, guest);
    expect(guest.pixels()).toEqual(host.pixels());
    host.draw(line(RED, 10));
    guest.draw(down(BLUE, 20));
    meet(host, guest);
    expect(guest.pixels()).toEqual(host.pixels());
    expect(host.at(1, 1)).toBe(GREY);
  });
});

test("a stroke that cannot be drawn does not stop the others", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    together((one, other) => {
      one.draw({ strokeId: "bad", tool: "line", color: RED, size: 3 });
      one.draw(line(BLUE, 10));
      meet(one, other);
      expect(other.at(20, 10)).toBe(BLUE);
      expect(one.pixels()).toEqual(other.pixels());
    });
    expect(logged).toHaveBeenCalled();
  } finally {
    logged.mockRestore();
  }
});

test("what is no stroke in the list does not stop those after it", () => {
  together((one, other) => {
    one.list.push([null, 4, "line", []] as unknown as StrokeEnvelope[]);
    one.draw(line(RED, 10));
    other.draw(down(BLUE, 20));
    meet(one, other);
    for (const { at } of [one, other]) expect([at(5, 10), at(20, 20)]).toEqual([RED, BLUE]);
    other.draw(clear(GREY));
    meet(one, other);
    expect(one.at(5, 10)).toBe(GREY);
    expect(one.pixels()).toEqual(other.pixels());
  });
});

test("a board that cannot get the host's size shows what is drawn still", () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const host = person(1);
  const guest = person(2, {
    resize: () => {
      throw new Error("no room");
    },
  });
  try {
    const image = {
      ...line(GREY, 0),
      tool: "image",
      dataURL: encodeBrushSurface(host.picture),
      end: { x: WIDTH, y: HEIGHT },
    };
    host.board.isShown(image);
    host.list.push([image]);
    host.draw(line(RED, 10));
    meet(host, guest);
    expect(guest.at(20, 10)).toBe(RED);
    guest.draw(line(BLUE, 20));
    meet(host, guest);
    expect(host.at(20, 20)).toBe(BLUE);
    expect(logged).toHaveBeenCalled();
  } finally {
    logged.mockRestore();
    host.dispose();
    guest.dispose();
  }
});

test("Clear takes away the strokes of any writer, whatever its name", () => {
  together((one, other) => {
    for (const [index, writer] of ["__proto__", "constructor", 7, {}].entries())
      other.list.push([{ ...line(RED, 5 + index * 5), writer } as unknown as StrokeEnvelope]);
    meet(one, other);
    one.draw(clear(GREY));
    meet(one, other);
    for (const { at } of [one, other])
      for (const y of [5, 10, 15, 20]) expect(at(20, y)).toBe(GREY);
  });
});
