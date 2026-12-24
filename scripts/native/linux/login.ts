// Yore's login screen on the display: `yore-compositor --login <folder>`, run
// by yore-greeter (session/yore-greeter) as greetd's user. It is the desktop's
// surface with nothing on it but the login: no Wayland server, no programs, no
// files of anybody's.
//
// It must never keep anybody out. What it does that cannot be seen to work is
// told by files the script reads: `beat` for as long as pictures are shown and
// keys can be heard, `started` once greetd has a session. A key that no view hears
// (Ctrl+Alt+Backspace) leaves for the login in text.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bindFontsReady } from "../../../sdk/platform/fonts.ts";
import { bindMobileHost } from "../../../sdk/platform/mobile.ts";
import {
  actOnComputer,
  computerActions,
} from "../../../sdk/platform/native/linux/computer-power.ts";
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import {
  connectDBus,
  systemBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { readLoginLook } from "../../../sdk/platform/native/linux/login-look.ts";
import { openLoginKeyboardList } from "../../../sdk/platform/native/linux/bluetooth-keyboards.ts";
import type { LinuxDisplay } from "../../../sdk/platform/native/linux/display.ts";
import { useComputerFormats } from "../../../sdk/platform/native/linux/formats.ts";
import { cancelGreetd, connectGreetd } from "../../../sdk/platform/native/linux/greetd.ts";
import type { LinuxKeyboard } from "../../../sdk/platform/native/linux/keyboard.ts";
import { createNativePixelWorkerSurfaces } from "../../../sdk/platform/native/pixels/worker-surfaces.ts";
import { bindPreferences } from "../../../sdk/platform/preferences.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import {
  bindEditorWorkerFactories,
  type EditorWorkerFactories,
} from "../../../sdk/gui/internal/editor-worker-factories.ts";
import { useComputerCalendar } from "../../../sdk/std/internal/calendar.ts";
import { computed, signal } from "../../../sdk/std/signal.ts";
import { COLOR_SCHEME_KEY } from "../../../sdk/system/appearance/internal/color-scheme-prefs.ts";
import { installDesktopEnvironment } from "../../../sdk/system/environment/internal/ui-environment.ts";
import { createDesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-binding.ts";
import { listDesktops } from "../../../shell/platforms/linux-greeter/desktops.ts";
import {
  createGreeter,
  parseRemembered,
  type GreeterChoices,
  type GreeterEnd,
} from "../../../shell/platforms/linux-greeter/greeter.ts";
import { listLayouts } from "../../../sdk/platform/native/linux/keyboard-layouts.ts";
import { installLoginScreens } from "../../../shell/platforms/linux-greeter/screens.ts";
import { openLoginView } from "../../../shell/platforms/linux-greeter/view.ts";
import { listUsers } from "../../../sdk/platform/native/linux/passwd.ts";
import {
  presentLinuxSurface,
  type LinuxSurfaceSession,
} from "../../../shell/platforms/linux-desktop/surface.ts";
import { createLoginRest } from "../../../shell/platforms/linux-greeter/rest.ts";
import { createStrangers } from "../../../shell/platforms/linux-desktop/strangers.ts";
import type { AssetReader } from "../../../shell/platforms/macos-app/window.ts";
import type { PackagedAppPlatform } from "../../../shell/platforms/macos-app/run.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { createNativeStorage } from "../storage.ts";
import { LOGIN_STATUS } from "./ending.ts";
import { isLoginWell } from "./login-health.ts";

export interface LinuxLoginOptions {
  readonly platform: PackagedAppPlatform;
  readonly folders: XdgFolders;
  /** The script's folder. */
  readonly run: string;
  readonly size: { readonly width: number; readonly height: number };
  /** Null in a window of another session, as is its keyboard. */
  readonly display: LinuxDisplay | null;
  readonly keyboard: LinuxKeyboard | null;
  /** A press in a text field asks one of them where its text runs. */
  readonly workers: EditorWorkerFactories;
}

const BEAT_MS = 2000;
const ENDING_MS = 3000;
/** How long greetd may take to end the login that was begun. */
const CANCEL_MS = 1000;
const CTRL = new Set([29, 97]);
const ALT = new Set([56, 100]);
const BACKSPACE = 14;
/** The window's events of a key, and its bit for Caps Lock. */
const KEY_DOWN = 6;
const KEY_UP = 7;
const CAPS_LOCK = 0x2000;

/** The number of who logged in last. */
function lastUid(memory: string): number | null {
  try {
    return parseRemembered(readFileSync(memory, "utf8")).uid;
  } catch {
    return null;
  }
}

/** Runs the login screen; how it ended. */
export async function runLinuxLogin(options: LinuxLoginOptions): Promise<GreeterEnd> {
  const { platform, folders, run, keyboard } = options;
  const socket = process.env["GREETD_SOCK"];
  if (!socket) throw new Error("There is no greetd to log in with ($GREETD_SOCK)");
  // Passwords are typed here.
  keepOutOfDumps();
  // Before the display is taken: with none there is nothing to show.
  const greetd = await connectGreetd(socket);
  const result: { how: GreeterEnd } = { how: "fault" };
  /** Who can log in: whose keyboards are let in. Until it is known only the
   *  administrator's are, and none is asked about. */
  const uids = signal<readonly number[] | null>(null);
  /** Before the devices are first heard. Whoever is let in here is so for this
   *  screen only: nobody is known to be the user yet. */
  const strangers =
    options.display &&
    createStrangers({
      letIn: options.display.letIn.bind(options.display),
      list: openLoginKeyboardList({ users: () => uids.get() }),
      lasting: () => false,
    });
  strangers?.start();
  const releases: Array<() => void> = [
    () => {
      greetd.close();
    },
  ];
  const release = () => {
    for (const stop of releases.splice(0).reverse())
      try {
        stop();
      } catch (error) {
        console.error("[login] teardown:", error);
      }
  };
  try {
    const kept = join(folders.data, "yore-login");
    mkdirSync(kept, { recursive: true });
    const stopEditors = bindEditorWorkerFactories(options.workers);
    releases.push(() => {
      stopEditors().catch((error: unknown) => {
        console.error("[login] teardown:", error);
      });
    });
    const storage = createNativeStorage(kept);
    releases.push(() => {
      storage.dispose();
    });
    releases.push(bindStorageHost(storage));
    releases.push(useComputerCalendar());
    releases.push(useComputerFormats());
    const memory = join(folders.home, "choices.json");
    const look = readLoginLook(lastUid(memory));
    storage.local.set(COLOR_SCHEME_KEY, look);
    releases.push(bindMobileHost({ coarsePointer: () => false, initializeShell: () => false }));
    const native = platform.native();
    releases.push(() => {
      native.dispose();
    });
    const assets: AssetReader = (path) => platform.readAsset(path);
    if (platform.readAssetNow) assets.now = platform.readAssetNow.bind(platform);
    if (platform.rasterizeSvg) assets.rasterizeSvg = platform.rasterizeSvg.bind(platform);
    /** What is copied from a field here is for no program after it. */
    let copied = "";
    await presentLinuxSurface({
      native,
      layout: platform.layout,
      readAsset: assets,
      size: options.size,
      clipboard: {
        readText: () => copied,
        writeText(text) {
          copied = text;
          return true;
        },
      },
      workerSurfaces: () => createNativePixelWorkerSurfaces(native.kit),
      startSession(surface): Promise<LinuxSurfaceSession> {
        const ended = new AbortController();
        const stops: Array<() => void> = [];
        const end = (next: GreeterEnd) => {
          if (ended.signal.aborted) return;
          result.how = next;
          // The desktop's first picture comes after this one.
          if (next === "started")
            try {
              options.display?.stay();
            } catch (error) {
              console.warn("[login] the console may show before the desktop:", String(error));
            }
          // The session waits for this process to be gone.
          setTimeout(() => {
            console.error("[login] it did not end");
            process.exit(LOGIN_STATUS[next]);
          }, ENDING_MS).unref();
          ended.abort();
        };
        stops.push(bindPreferences(surface.preferences));
        stops.push(bindFontsReady(() => surface.environment.services.fonts.ready(["ui", "mono"])));
        stops.push(installDesktopEnvironment(surface.environment));
        stops.push(installLoginScreens(surface.environment.services.geometry, options.display));
        const windows = createDesktopWindowSystem(surface.environment.services.scheduler);
        stops.push(() => {
          windows.dispose();
        });
        const system = Promise.resolve().then(() => connectDBus(systemBusAddress()));
        stops.push(() => {
          system.then(
            (bus) => {
              bus.close();
            },
            () => {},
          );
        });
        const choices = signal<GreeterChoices>({
          users: null,
          desktops: listDesktops(folders.dataDirs, {
            locale: process.env["LC_ALL"] ?? process.env["LANG"] ?? "",
          }),
          layouts: [],
          actions: [],
        });
        /** Adds what is found; one that cannot be read is left out. */
        const add = (what: string, found: Promise<Partial<GreeterChoices>>) => {
          found.then(
            (more) => {
              choices.set({ ...choices.get(), ...more });
            },
            (error: unknown) => {
              console.warn(`[login] no ${what}:`, String(error));
            },
          );
        };
        const capsLock = signal(false);
        const key = (name: string) => process.env[name] ?? "";
        const greeter = createGreeter({
          greetd,
          run,
          memory,
          choices,
          keyboard: {
            layout: key("XKB_DEFAULT_LAYOUT"),
            variant: key("XKB_DEFAULT_VARIANT"),
            model: key("XKB_DEFAULT_MODEL"),
            options: key("XKB_DEFAULT_OPTIONS"),
          },
          typeBy({ layout, variant }) {
            // In another desktop's window the keyboard is that desktop's.
            keyboard?.configure({
              layouts: [{ layout, variant }],
              active: 0,
              model: key("XKB_DEFAULT_MODEL"),
              options: key("XKB_DEFAULT_OPTIONS"),
              delay: 400,
              rate: 30,
            });
          },
          capsLock,
          act: async (action) => {
            await actOnComputer(await system, action);
          },
          end,
        });
        const terminate = () => {
          end("fault");
        };
        for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
          process.on(name, terminate);
          stops.push(() => {
            process.off(name, terminate);
          });
        }
        const { display } = options;
        const rest =
          display &&
          createLoginRest({
            sleep: (dark) => {
              display.sleep(dark);
            },
            isLit: () => surface.isLit(),
          });
        if (rest) {
          const looking = setInterval(() => {
            rest.look();
          }, 1000);
          stops.push(() => {
            clearInterval(looking);
          });
        }
        const held = new Set<number>();
        const holds = (keys: ReadonlySet<number>) => [...keys].some((each) => held.has(each));
        const dispose = () => {
          for (const stop of stops.splice(0).reverse()) stop();
          return Promise.resolve();
        };
        return Promise.resolve({
          windows,
          signal: ended.signal,
          async start() {
            stops.push(
              openLoginView(
                surface.environment,
                greeter,
                computed(() => (uids.get() && strangers ? strangers.typing.get() : [])),
              ),
            );
            add(
              "users",
              listUsers().then(
                (users) => {
                  uids.set(users.map((each) => each.uid));
                  strangers?.start();
                  return { users };
                },
                (error: unknown) => {
                  // One can still type a name.
                  choices.set({ ...choices.get(), users: [] });
                  uids.set([]);
                  throw error;
                },
              ),
            );
            add(
              "layouts",
              listLayouts().then((layouts) => ({ layouts })),
            );
            add(
              "power actions",
              system.then(computerActions).then((actions) => ({ actions })),
            );
            // For the start-up picture, which is to look the same
            // (start-up/yore-start-up).
            const { scale } = surface.geometry().geometry;
            try {
              writeFileSync(join(folders.home, "shown"), `${String(scale)} ${look}\n`);
            } catch (error) {
              console.warn("[login] how it looks is not remembered:", String(error));
            }
            // Only what reached the screens counts, unless they are another
            // session's now: then nobody waits for this one.
            const isOver = () => ended.signal.aborted;
            while (!isOver()) {
              await surface.shown();
              if (surface.peer.poll().presentedFrame > 0 || !surface.isLit()) break;
            }
            for (let beats = 1; !isOver(); ) {
              if (await isLoginWell(surface, options.display))
                writeFileSync(join(run, "beat"), String(beats++));
              await new Promise((resolve) => {
                setTimeout(resolve, BEAT_MS).unref();
              });
            }
          },
          pump() {},
          flush() {},
          take(event) {
            if (strangers?.take(event)) return true;
            if (rest?.take(event.values)) return true;
            const { values } = event;
            const kind = values[0];
            if (kind === KEY_DOWN || kind === KEY_UP)
              capsLock.set(((values[8] ?? 0) & CAPS_LOCK) !== 0);
            return false;
          },
          // Nobody uses the login screen from another computer.
          visitor: { here() {}, events: () => [], end() {}, active: () => false },
          placePointer() {},
          write() {},
          letGo() {},
          typing: () => false,
          // Nobody uses it from elsewhere.
          asksPermission: () => false,
          takeQuestionAway: () => false,
          readable: () => "all",
          key({ evdev, down }, route) {
            if (down) held.add(evdev);
            else held.delete(evdev);
            if (down && evdev === BACKSPACE && holds(CTRL) && holds(ALT)) end("text");
            else route();
          },
          press(route) {
            route();
          },
          release(_at, route) {
            route();
          },
          moved() {},
          dragPaths: () => false,
          dragging: () => false,
          dispose,
        });
      },
    });
  } catch (error) {
    // greetd has its session: what goes wrong after is nobody's trouble.
    if (result.how !== "started") throw error;
    console.error("[login] it did not end cleanly:", error);
  } finally {
    release();
    strangers?.dispose();
    // A login that is begun outlives this, and the next program's first would
    // be refused. The next screen of this kind ends it itself.
    if (result.how === "text" || result.how === "fault")
      await cancelGreetd(socket, CANCEL_MS).catch((error: unknown) => {
        console.warn("[login] the login is not ended:", String(error));
      });
  }
  return result.how;
}
