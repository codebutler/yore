// The wallpapers and screen savers of the desktop: each a program of its own
// (../linux-programs/wallpaper) whose window is shown as the background, or
// over everything, and which is told what stands on the desktop. One that
// dies leaves the picture that was behind it.
import type { ChildProcess } from "node:child_process";
import type { DesktopObstacleRect } from "../../../sdk/platform/desktop-obstacles.ts";
import type { RawInputSample } from "../../../sdk/platform/input.ts";
import { feedLine, type DesktopFeed, type Taken } from "../linux-programs/wallpaper/feed.ts";
import type { OwnLayer } from "./clients.ts";
import type { DesktopVisualProgram } from "./programs.ts";

/** How often what stands on the desktop is looked at. */
const LOOK_MS = 100;
/** How much may wait for a program that does not read: then it hears no more
 *  of the pointer until it has. */
const BACKLOG = 64 * 1024;

interface Run {
  child: ChildProcess | null;
  readonly ends: (() => void)[];
}

export interface VisualsOptions {
  showAs(pid: number, layer: OwnLayer): () => void;
  obstacles(): readonly DesktopObstacleRect[];
  /** Whether the desktop is on a screen now. */
  isSeen(): boolean;
  taken(): readonly Taken[];
  onInput(heard: (sample: RawInputSample) => void): () => void;
}

export function createVisual(
  options: VisualsOptions,
  layer: OwnLayer,
  launch: () => Promise<ChildProcess>,
): DesktopVisualProgram {
  let run = null as Run | null;

  const stop = () => {
    const was = run;
    run = null;
    if (!was) return;
    for (const end of was.ends.splice(0)) end();
    // Its input ending is its end; one that hangs is not waited for.
    was.child?.stdin?.end();
    was.child?.kill("SIGKILL");
  };

  return {
    async start() {
      if (run) return;
      const mine: Run = { child: null, ends: [] };
      run = mine;
      let child: ChildProcess;
      try {
        child = await launch();
      } catch (error) {
        if (run === mine) run = null;
        throw error;
      }
      mine.child = child;
      child.once("exit", () => {
        if (run === mine) stop();
      });
      const { pid, stdin } = child;
      // Stopped while it was starting.
      if (run !== mine || pid === undefined || !stdin) {
        child.kill("SIGKILL");
        return;
      }
      stdin.on("error", () => {});
      const tell = (feed: DesktopFeed) => {
        stdin.write(feedLine(feed));
      };
      let said = "";
      const look = () => {
        if (said && !options.isSeen()) return;
        const feed: DesktopFeed = {
          type: "desktop",
          standing: options
            .obstacles()
            .map(({ id, kind, left, top, right, bottom }) => [id, kind, left, top, right, bottom]),
          taken: options.taken(),
        };
        const now = JSON.stringify(feed);
        if (now === said) return;
        said = now;
        tell(feed);
      };
      mine.ends.push(options.showAs(pid, layer));
      // A saver is over all of it, and hears nothing.
      if (layer === "saver") return;
      look();
      const timer = setInterval(look, LOOK_MS);
      mine.ends.push(
        () => {
          clearInterval(timer);
        },
        options.onInput((input) => {
          if (input.type !== "pointer" || stdin.writableLength > BACKLOG) return;
          tell({ type: "pointer", sample: input.sample, dx: input.movementX, dy: input.movementY });
        }),
      );
    },
    stop,
    isActive: () => run !== null,
  };
}
