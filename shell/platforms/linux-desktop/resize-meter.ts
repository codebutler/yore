// How well a program's picture keeps up with its window while that is resized:
// `YORE_RESIZE_DEBUG=1` on the desktop logs a line for each resize
// (`[resize]`, in ~/.local/state/yore/desktop.log).

interface Size {
  readonly width: number;
  readonly height: number;
}

const middle = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

const key = ({ width, height }: Size) =>
  `${String(Math.round(width))}x${String(Math.round(height))}`;

export interface ResizeMeter {
  /** The program was told a size. */
  asked(size: Size): void;
  /** The program has drawn one. */
  drew(size: Size): void;
  /** The desktop shows a frame: `picture` in a window with room for `room`,
   *  while the pointer asks for `wanted`. */
  shown(picture: Size, room: Size, wanted: Size, note?: string): void;
  stalled(): void;
  /** One line of what happened. */
  report(): string;
}

export function resizeMeter(now: () => number = () => performance.now()): ResizeMeter {
  const started = now();
  const told = new Map<string, number>();
  const took: number[] = [];
  const behind: number[] = [];
  let frames = 0;
  let wrong = 0;
  let worst = 0;
  let pictures = 0;
  let stalls = 0;
  let last: Size | null = null;
  let jump = 0;
  /** What the window showed, one after another. */
  const sizes: string[] = [];
  let lastStep = "";
  return {
    asked(size) {
      if (!told.has(key(size))) told.set(key(size), now());
    },
    drew(size) {
      pictures++;
      const at = told.get(key(size));
      if (at !== undefined) took.push(now() - at);
    },
    shown(picture, room, wanted, note = "") {
      frames++;
      if (last)
        jump = Math.max(
          jump,
          Math.abs(room.width - last.width),
          Math.abs(room.height - last.height),
        );
      last = room;
      const step = `${key(room)}${note}`;
      if (step !== lastStep && sizes.length < 80)
        sizes.push(`+${String(Math.round(now() - started))} ${step}`);
      lastStep = step;
      const off = Math.max(
        Math.abs(picture.width - room.width),
        Math.abs(picture.height - room.height),
      );
      // A window may sit at half a pixel on its way.
      if (off > 1) wrong++;
      worst = Math.max(worst, off);
      behind.push(
        Math.max(Math.abs(wanted.width - room.width), Math.abs(wanted.height - room.height)),
      );
    },
    stalled: () => void stalls++,
    report: () =>
      `[resize] ${String(Math.round(now() - started))} ms, ${String(frames)} frames, ` +
      `jumps of up to ${String(Math.round(jump))} px, ` +
      `${String(wrong)} with the wrong picture (by up to ${String(Math.round(worst))} px), ` +
      `${String(pictures)} pictures, ${String(Math.round(middle(took)))} ms from size to picture ` +
      `(at most ${String(Math.round(Math.max(0, ...took)))}), window ${String(Math.round(middle(behind)))} px ` +
      `behind the pointer (at most ${String(Math.round(Math.max(0, ...behind)))}), ${String(stalls)} stalls; ${sizes.join(", ")}`,
  };
}
