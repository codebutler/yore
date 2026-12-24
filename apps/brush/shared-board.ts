// The board of a session, drawn in the order of the shared list of strokes, so
// that everybody sees the same picture. A stroke that arrives belongs before
// one that is drawn already when two people drew at once: then the board goes
// back to a picture it kept, and draws again from there. That is done aside, in
// pieces; the window shows the old picture until the new one is whole.

import type { CanvasPixels } from "../../sdk/gui/toolkit.ts";
import { isRecord } from "../../sdk/std/record.ts";
import { applyStroke, type StrokeEnvelope, type StrokeTarget } from "./strokes.ts";

/** How long the board draws before others get their turn. */
const PIECE_MS = 30;
/** What the kept pictures may take in memory: about 20 of the largest board. */
const KEPT_BYTES = 32 * 1024 * 1024;

/** The strokes in the shared list. A guest can put anything in it. */
export function strokesIn(list: readonly unknown[]): StrokeEnvelope[] {
  return list.filter((entry): entry is StrokeEnvelope => isRecord(entry));
}

/** Who made a stroke, as Clear counts them. Older versions do not say which of
 *  one person's windows it was. */
function writerOf(stroke: StrokeEnvelope): string {
  const writer: unknown = stroke.writer ?? stroke.fromPubkey;
  return typeof writer === "string" ? writer : "";
}

/** The stroke as `writer` puts it at the end of the list as it has it. */
export function strokeOf(
  writer: string,
  stroke: StrokeEnvelope,
  strokes: readonly StrokeEnvelope[],
): StrokeEnvelope {
  if (stroke.tool !== "clear") return { ...stroke, writer };
  const seen = new Map<string, number>();
  for (const earlier of strokes) {
    const by = writerOf(earlier);
    seen.set(by, (seen.get(by) ?? 0) + 1);
  }
  return { ...stroke, writer, seen: [...seen] };
}

/** Whether the maker of `clear` had seen this writer's stroke of this number. */
function isSeen(clear: StrokeEnvelope, writer: string, count: number): boolean {
  const seen: unknown = clear.seen;
  // Older versions do not say what they had seen.
  if (!Array.isArray(seen)) return true;
  const entry: unknown = seen.find((one: unknown) => Array.isArray(one) && one[0] === writer);
  const most: unknown = Array.isArray(entry) ? entry[1] : 0;
  return typeof most !== "number" || count <= most;
}

/** What makes the picture of `strokes`: the strokes to draw, in order. A Clear
 *  takes away what its maker had seen, and leaves what others drew meanwhile. A
 *  fill goes in any case: without the lines around it, it would cover the board. */
export function boardSteps(strokes: readonly StrokeEnvelope[]): StrokeEnvelope[] {
  const counts = new Map<string, number>();
  let steps: { stroke: StrokeEnvelope; writer: string; count: number }[] = [];
  for (const stroke of strokes) {
    const writer = writerOf(stroke);
    // One writer's strokes are in the list in the order they were made, and
    // reach everybody in it, so a number says which of them were seen.
    const count = (counts.get(writer) ?? 0) + 1;
    counts.set(writer, count);
    const step = { stroke, writer, count };
    if (stroke.tool === "image") steps = [step];
    else if (stroke.tool === "clear") {
      const left = steps.filter(
        (earlier) =>
          !["image", "clear", "fill"].includes(earlier.stroke.tool) &&
          !isSeen(stroke, earlier.writer, earlier.count),
      );
      steps = [step, ...left];
    } else steps.push(step);
  }
  return steps.map(({ stroke }) => stroke);
}

/** How many strokes at the start of both are the same. */
function agreed(one: readonly StrokeEnvelope[], other: readonly StrokeEnvelope[]): number {
  let count = 0;
  while (count < one.length && one[count] === other[count]) count++;
  return count;
}

/** The picture after the first `count` steps. */
interface KeptPicture {
  count: number;
  pixels: CanvasPixels;
}

export interface SharedBoard {
  /** Draws what is new in the list. */
  update(): void;
  /** The picture in the window is this stroke's already. */
  isShown(stroke: StrokeEnvelope): void;
  /** Draws all that is left, at once: the picture is about to be saved. */
  finish(): void;
  stop(): void;
}

export interface SharedBoardOptions {
  /** The shared list. */
  strokes: () => readonly StrokeEnvelope[];
  /** The part of the window's picture that is shared. */
  board: () => StrokeTarget;
  /** The host's picture is in the list: true when the board had another size. */
  resize: (image: StrokeEnvelope) => boolean;
  /** Empties the board, as it is before the first stroke. */
  empty: (board: StrokeTarget) => void;
  /** The window shows all of the list. */
  onWhole: () => void;
  /** For tests: the clock, and how the next piece gets its turn. */
  now?: () => number;
  later?: (work: () => void) => void;
  keptBytes?: number;
}

export function createSharedBoard({
  strokes,
  board,
  resize,
  empty,
  onWhole,
  now = () => performance.now(),
  later = (work) => void setTimeout(work, 0),
  keptBytes = KEPT_BYTES,
}: SharedBoardOptions): SharedBoard {
  let steps: StrokeEnvelope[] = [];
  /** What the window shows. */
  let shown: StrokeEnvelope[] = [];
  /** The picture that is made aside, after its last piece. */
  let aside: { drawn: StrokeEnvelope[]; pixels: CanvasPixels | null } | null = null;
  /** Pictures of what is drawn: of `aside` when there is one, else of `shown`. */
  let kept: KeptPicture[] = [];
  let isWaiting = false;
  let isStopped = false;

  function keep(count: number, target: StrokeTarget): void {
    // Going through a long list, the last ones are worth the most.
    const since = count - (kept.at(-1)?.count ?? 0);
    if (since < Math.max(1, (steps.length - count) / 4)) return;
    kept.push({ count, pixels: target.readPixels() });
    let bytes = 0;
    for (const { pixels } of kept) bytes += pixels.data.byteLength;
    while (bytes > keptBytes && kept.length > 2) {
      // The one that leaves the smallest gap goes, seen from the newest. The
      // first stays: it is the host's own picture.
      let least = 1;
      let smallest = Infinity;
      for (let index = 1; index < kept.length - 1; index++) {
        const [before, one, after] = kept.slice(index - 1, index + 2);
        if (!before || !one || !after) continue;
        const gap = (after.count - before.count) / (count - one.count);
        if (gap >= smallest) continue;
        smallest = gap;
        least = index;
      }
      bytes -= kept.splice(least, 1)[0]?.pixels.data.byteLength ?? 0;
    }
  }

  /** Draws the next steps on `target`, until all are drawn or time is up. */
  function drawOn(drawn: StrokeEnvelope[], target: StrokeTarget, until: number): void {
    for (const step of steps.slice(drawn.length)) {
      try {
        applyStroke(step, target);
      } catch (error) {
        console.error("[brush] shared stroke replay failed:", error);
      }
      drawn.push(step);
      keep(drawn.length, target);
      if (now() >= until) return;
    }
  }

  function goBack(target: StrokeTarget): NonNullable<typeof aside> {
    const drawn = aside?.drawn ?? shown;
    const same = agreed(drawn, steps);
    kept = kept.filter(({ count, pixels }) => count <= same && fits(pixels, target));
    const from = kept.at(-1);
    return { drawn: drawn.slice(0, from?.count ?? 0), pixels: from?.pixels ?? null };
  }

  const fits = (pixels: CanvasPixels, target: StrokeTarget) =>
    pixels.width === target.width && pixels.height === target.height;

  function draw(ms: number): void {
    const until = now() + ms;
    const target = board();
    if (!aside && agreed(shown, steps) === shown.length) {
      drawOn(shown, target, until);
      if (shown.length === steps.length) {
        onWhole();
        return;
      }
      aside = { drawn: shown.slice(), pixels: target.readPixels() };
      wait();
      return;
    }
    if (
      !aside ||
      agreed(aside.drawn, steps) < aside.drawn.length ||
      (aside.pixels && !fits(aside.pixels, target))
    )
      aside = goBack(target);
    // The window's own canvas is drawn on, and is as it was before anybody
    // sees it: a piece is one turn.
    const old = target.readPixels();
    if (aside.pixels) target.writePixels(aside.pixels);
    else empty(target);
    drawOn(aside.drawn, target, until);
    if (aside.drawn.length === steps.length) {
      shown = aside.drawn;
      aside = null;
      onWhole();
      return;
    }
    aside.pixels = target.readPixels();
    target.writePixels(old);
    wait();
  }

  function wait(): void {
    if (isWaiting) return;
    isWaiting = true;
    later(() => {
      isWaiting = false;
      if (!isStopped && aside) tryDraw(PIECE_MS);
    });
  }

  function tryDraw(ms: number): void {
    try {
      draw(ms);
    } catch (error) {
      console.error("[brush] the shared board could not be drawn:", error);
    }
  }

  /** Without the size of the host's picture, the strokes are drawn still. */
  function tryResize(image: StrokeEnvelope): boolean {
    try {
      return resize(image);
    } catch (error) {
      console.error("[brush] the shared board could not get its size:", error);
      return false;
    }
  }

  return {
    update() {
      const list = strokes();
      const image = list.filter(({ tool }) => tool === "image").at(-1);
      if (image && tryResize(image)) {
        shown = [];
        kept = [];
        aside = null;
      }
      steps = boardSteps(list);
      // Else the next piece draws it, and what is drawn here is in the window.
      if (!isWaiting || !aside) tryDraw(PIECE_MS);
    },
    isShown(stroke) {
      steps = shown = [stroke];
      aside = null;
      kept = [];
      keep(1, board());
    },
    finish() {
      if (aside) tryDraw(Infinity);
    },
    stop() {
      isStopped = true;
      kept = [];
    },
  };
}
