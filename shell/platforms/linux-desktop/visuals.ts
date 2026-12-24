// The wallpapers and screen savers of the desktop: each a program of its own
// (../linux-programs/wallpaper) whose window is shown as the background, or
// over everything, and which is told what stands on the desktop. It runs once
// for each monitor, which it has to itself, as if there were no other. One that
// dies, on any of them, leaves the picture that was behind it on all.
import type { ChildProcess } from "node:child_process";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import type { DesktopObstacleRect } from "../../../sdk/platform/desktop-obstacles.ts";
import type { DesktopPointerSample } from "../../../sdk/platform/input-contract.ts";
import type { RawInputSample } from "../../../sdk/platform/input.ts";
import { holdsRect, ownScreens } from "../../../sdk/platform/screens.ts";
import { feedLine, type DesktopFeed, type Taken } from "../linux-programs/wallpaper/feed.ts";
import type { OwnLayer } from "./clients.ts";
import type { DesktopVisualProgram } from "./programs.ts";

/** How often what stands on the desktop is looked at. */
const LOOK_MS = 100;
/** How much may wait for a program that does not read: then it hears no more
 *  of the pointer until it has. */
const BACKLOG = 64 * 1024;

/** One monitor's. */
interface Picture {
  screen: DesktopRect;
  child: ChildProcess | null;
  /** What it was last told stands there. */
  said: string;
  /** Shows it no more. */
  hide: () => void;
}

interface Run {
  readonly pictures: Picture[];
  /** Whose the pointer is: the monitor it is on, or was pressed on. */
  pointer: Picture | null;
  readonly ends: (() => void)[];
}

export interface VisualsOptions {
  /** Shows the window of program `pid` on that screen. */
  showAs(pid: number, layer: OwnLayer, screen: () => DesktopRect): () => void;
  /** The monitors, the main one first. */
  screens(): readonly DesktopRect[];
  onScreensChange(listener: () => void): () => void;
  obstacles(): readonly DesktopObstacleRect[];
  /** Whether anybody sees the desktop now. */
  isSeen(): boolean;
  /** What the taskbar takes of the main one. */
  taken(): readonly Taken[];
  onInput(heard: (sample: RawInputSample) => void): () => void;
}

export function createVisual(
  options: VisualsOptions,
  layer: OwnLayer,
  launch: () => Promise<ChildProcess>,
): DesktopVisualProgram {
  let run = null as Run | null;

  const tell = ({ child }: Picture, feed: DesktopFeed) => {
    child?.stdin?.write(feedLine(feed));
  };

  /** What stands on a picture's monitor, in the monitor's own places. */
  const look = (picture: Picture) => {
    if (!picture.child || (picture.said && !options.isSeen())) return;
    const { left: x, top: y, width, height } = picture.screen;
    const [main] = options.screens();
    const feed: DesktopFeed = {
      type: "desktop",
      standing: options
        .obstacles()
        .filter(
          ({ left, top, right, bottom }) =>
            right > x && bottom > y && left < x + width && top < y + height,
        )
        .map(({ id, kind, left, top, right, bottom }) => [
          id,
          kind,
          left - x,
          top - y,
          right - x,
          bottom - y,
        ]),
      taken: main && holdsRect(picture.screen, main) ? options.taken() : [],
    };
    const now = JSON.stringify(feed);
    if (now === picture.said) return;
    picture.said = now;
    tell(picture, feed);
  };

  const point = (mine: Run, sample: DesktopPointerSample, dx: number, dy: number) => {
    const { x, y } = sample;
    const on = mine.pictures.find(
      ({ screen: { left, top, width, height } }) =>
        x >= left && y >= top && x < left + width && y < top + height,
    );
    const before = mine.pointer;
    const { phase, buttons } = sample;
    // What is dragged from one monitor to another stays the first one's.
    const goesOn = phase !== "down" && (buttons || (phase !== "move" && phase !== "click"));
    const to = before && goesOn ? before : (on ?? before);
    if (!to) return;
    mine.pointer = to;
    const say = (picture: Picture, as: DesktopPointerSample["phase"]) => {
      if ((picture.child?.stdin?.writableLength ?? 0) > BACKLOG) return;
      const { left, top } = picture.screen;
      tell(picture, {
        type: "pointer",
        sample: { ...sample, phase: as, x: x - left, y: y - top },
        dx,
        dy,
      });
    };
    if (before && before !== to) say(before, "leave");
    say(to, phase);
  };

  const end = ({ child, hide }: Picture) => {
    hide();
    // Its input ending is its end; one that hangs is not waited for.
    child?.stdin?.end();
    child?.kill("SIGKILL");
  };

  const stop = () => {
    const was = run;
    run = null;
    if (!was) return;
    for (const each of was.ends.splice(0)) each();
    for (const picture of was.pictures.splice(0)) end(picture);
  };

  /** Runs the program for `picture`'s monitor. */
  const show = async (mine: Run, picture: Picture) => {
    const child = await launch();
    const { pid, stdin } = child;
    // Stopped while it was starting.
    if (!mine.pictures.includes(picture) || pid === undefined || !stdin) {
      child.kill("SIGKILL");
      return;
    }
    picture.child = child;
    child.once("exit", () => {
      if (run === mine && mine.pictures.includes(picture)) stop();
    });
    stdin.on("error", () => {});
    picture.hide = options.showAs(pid, layer, () => picture.screen);
    // A saver is over all of it, and hears nothing.
    if (layer !== "saver") look(picture);
  };

  /** Has a picture on each monitor there is, and none more. */
  const follow = async (mine: Run) => {
    const screens = ownScreens(options.screens());
    for (const picture of mine.pictures.splice(screens.length)) {
      if (mine.pointer === picture) mine.pointer = null;
      end(picture);
    }
    const added: Picture[] = [];
    for (const [at, screen] of screens.entries()) {
      const known = mine.pictures[at];
      if (known) known.screen = screen;
      else added.push({ screen, child: null, said: "", hide: () => {} });
    }
    mine.pictures.push(...added);
    try {
      await Promise.all(added.map((picture) => show(mine, picture)));
    } catch (error) {
      if (run === mine) stop();
      throw error;
    }
  };

  return {
    async start() {
      if (run) return;
      const mine: Run = { pictures: [], pointer: null, ends: [] };
      run = mine;
      mine.ends.push(
        options.onScreensChange(() => {
          follow(mine).catch((error: unknown) => {
            console.error("[linux-desktop] a wallpaper is not on every monitor:", error);
          });
        }),
      );
      if (layer !== "saver") {
        const timer = setInterval(() => {
          for (const picture of mine.pictures) look(picture);
        }, LOOK_MS);
        mine.ends.push(
          () => {
            clearInterval(timer);
          },
          options.onInput((input) => {
            if (input.type === "pointer")
              point(mine, input.sample, input.movementX, input.movementY);
          }),
        );
      }
      await follow(mine);
    },
    stop,
    isActive: () => run !== null,
  };
}
