// Runs one wallpaper or screen saver (`yore-wallpaper --run=pipes`) in one
// plain window. The desktop that started it shows that window as its
// background, or over everything, and tells it what stands on the desktop
// (feed.ts); run by hand it is a window that shows the visual.
import {
  bindDesktopObstacleHost,
  type DesktopObstacleRect,
} from "../../../../sdk/platform/desktop-obstacles.ts";
import { bindInputObservers, type RawInputSample } from "../../../../sdk/platform/input.ts";
import { Color } from "../../../../sdk/gui/toolkit.ts";
import { quitApp } from "../../../../sdk/system/apps.ts";
import { emit } from "../../../../sdk/system/bus.ts";
import { reserveStrut } from "../../../../sdk/system/windows/internal/index.ts";
import { TOPIC_EDGE } from "../../../../sdk/system/windows/state.ts";
import { mountToolkitWindow } from "../../../../sdk/system/windows/toolkit-app.ts";
import { bindSeam } from "../../seams.ts";
import { feedReader, type DesktopFeed } from "./feed.ts";
import { VISUALS } from "./visuals.ts";

/** How often a visual that ended by itself (Escape) is noticed. */
const ENDED_CHECK_MS = 250;

/** What the desktop says of itself, as this process's own desktop. */
function followDesktop(ended: () => void): () => void {
  let standing: readonly DesktopObstacleRect[] = [];
  let struts: (() => void)[] = [];
  let taken = "";
  const observers = new Set<(sample: RawInputSample) => void>();
  const hear = (feed: DesktopFeed) => {
    if (feed.type === "desktop") {
      standing = feed.standing.map(([id, kind, left, top, right, bottom]) => ({
        id,
        kind,
        frame: null,
        left,
        top,
        right,
        bottom,
      }));
      if (taken === JSON.stringify(feed.taken)) return;
      taken = JSON.stringify(feed.taken);
      for (const release of struts) release();
      struts = feed.taken.map(reserveStrut);
      emit(TOPIC_EDGE, null);
      return;
    }
    for (const type of ["pointer", "mouse-pointer"] as const)
      for (const observer of Array.from(observers))
        observer({ type, sample: feed.sample, movementX: feed.dx, movementY: feed.dy });
  };
  const read = feedReader(hear);
  const { stdin } = process;
  const heard = (chunk: string) => {
    read(chunk);
  };
  stdin.setEncoding("utf8");
  stdin.on("data", heard);
  stdin.once("end", ended);
  const releases = [
    bindSeam("bindDesktopObstacleHost", () => bindDesktopObstacleHost({ read: () => standing })),
    bindSeam("bindInputObservers", () =>
      bindInputObservers({
        onInput(callback) {
          observers.add(callback);
          return () => {
            observers.delete(callback);
          };
        },
        isAppInputCaptured: () => false,
      }),
    ),
  ];
  return () => {
    stdin.off("data", heard);
    stdin.off("end", ended);
    for (const release of [...releases.reverse(), ...struts]) release();
  };
}

export function create() {
  const id = process.argv.find((arg) => arg.startsWith("--run="))?.slice("--run=".length) ?? "";
  // Told by a desktop through a pipe; a terminal's input is not for it.
  const told = !process.stdin.isTTY && process.env["YORE_WALLPAPER"] !== undefined;
  const ends: (() => void)[] = [];
  let shown = false;
  const quit = () => {
    void quitApp("wallpaper");
  };

  async function show() {
    if (shown) return;
    shown = true;
    const load = Object.hasOwn(VISUALS, id) ? VISUALS[id] : undefined;
    if (!load) {
      console.error(`yore-wallpaper: --run= one of ${Object.keys(VISUALS).join(", ")}`);
      process.exitCode = 64;
      quit();
      return;
    }
    if (told) ends.push(followDesktop(quit));
    const app = await load();
    await mountToolkitWindow(
      {
        app: "wallpaper",
        title: id,
        // The desktop gives it its whole size and no frame.
        noTitlebar: told,
        seeThrough: told,
        width: 960,
        height: 600,
        rememberGeom: false,
      },
      (win) => {
        if (told) win.appearance({ clientDecorated: true });
        win.background(told ? Color.transparent : Color.background);
      },
    );
    const visual = app.create();
    visual.start();
    const timer = setInterval(() => {
      if (!visual.isActive()) quit();
    }, ENDED_CHECK_MS);
    ends.push(() => {
      clearInterval(timer);
      visual.stop();
    });
  }

  return {
    show,
    hide: quit,
    isVisible: () => shown,
    onQuit() {
      for (const end of ends.splice(0).reverse()) end();
    },
  };
}
