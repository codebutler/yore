// The games (or programs) that an app of Yore's keeps for an emulator that is
// a program of the system's: what they are called, their settings, and those
// that run. Each has a window of its own, with its own name and icon, and goes
// on without the app.
import { homedir } from "node:os";
import {
  connectDBus,
  sessionBusAddress,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { menuCategories } from "../../../../sdk/platform/native/linux/desktop-entry.ts";
import { requestActivationToken } from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import {
  guestPrefix,
  guestUnit,
  runningGuests,
  sessionEnvironment,
  startGuest,
  stopGuest,
  watchGuest,
} from "../../../../sdk/platform/native/linux/programs/guest-program.ts";
import { soundEnvironment } from "../../../../sdk/platform/native/linux/programs/heard.ts";
import {
  entryId,
  programEntries,
} from "../../../../sdk/platform/native/linux/programs/program-entries.ts";
import { childEnvironment } from "../../../../sdk/platform/native/linux/pty.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { signal, type ReadSignal } from "../../../../sdk/std/signal.ts";
import { getProc } from "../../../../sdk/system/apps.ts";
import { alertDialog, type DialogParent } from "../../../../sdk/system/dialog.ts";
import {
  wantPackages,
  type OptionalPackageName,
} from "../../../../sdk/system/optional-packages.ts";
import { readLocalStorage, writeLocalStorage } from "../../../../sdk/system/prefs/storage.ts";
import { freeId, readItems, type ShelfItem, type ShelfValue } from "./items.ts";

export type { ShelfItem, ShelfValue } from "./items.ts";

/** How one is started. */
export interface ShelfStart {
  readonly command: readonly string[];
  /** Where it starts. */
  readonly folder: string;
  readonly environment?: Readonly<Record<string, string>>;
  /** It runs in a sandbox: around it is only what starting it takes, and none
   *  of the session's environment. */
  readonly apart?: boolean;
  /** Open files it finds as 3, 4, … */
  readonly files?: readonly number[];
  /** Called once it was started, or if it is not. */
  readonly close?: () => void;
  /** Called once it has ended: whether it ever really ran. */
  readonly over?: (started: boolean) => Promise<void>;
}

export interface ShelfOptions {
  /** The app's id. */
  readonly app: string;
  /** The app's icon, and its games'. */
  readonly icon: string;
  /** Where the menus of other desktops have them, as in a manifest; "game"
   *  if not given. */
  readonly category?: string;
  /** What it stands on, and what for, in a sentence. */
  readonly packages: readonly OptionalPackageName[];
  readonly purpose: string;
  /** Those that are always there, and cannot be removed. */
  readonly fixed?: readonly ShelfItem[];
  /** `names`: what a sandbox has to hand on of the environment, for its
   *  windows to be known as this one's. */
  start(
    item: ShelfItem,
    names: Readonly<Record<string, string>>,
    file?: string,
  ): ShelfStart | Promise<ShelfStart>;
  /** What else has to be there first, once the packages are: false when the
   *  user would rather not. */
  prepare?(parent?: DialogParent): Promise<boolean>;
}

/** A program that ends sooner than this, and not well, never started. */
const STARTED_MS = 4000;

export function openShelf(options: ShelfOptions) {
  const { app, icon, fixed = [] } = options;
  const key = `yore.${app}.shelf`;
  const folders = xdgFolders(process.env, homedir());
  const entries = programEntries(folders.data, app);
  // Of one that is always there only what the user changed counts.
  const changed = readItems(readLocalStorage(`${key}.fixed`));
  const items = signal<readonly ShelfItem[]>([
    ...fixed.map((item) => {
      const { menu, values } = changed.find(({ id }) => id === item.id) ?? item;
      return { ...item, menu, values };
    }),
    ...readItems(readLocalStorage(key)),
  ]);
  const running = signal<ReadonlySet<string>>(new Set());
  const starting = new Set<string>();
  const followed = new Map<string, Promise<unknown>>();
  const ended = new AbortController();
  /** Windows' `app_id` of an item. */
  const windowId = (item: Pick<ShelfItem, "id">) => entryId(app, item.id);
  const isFixed = (id: string) => fixed.some((item) => item.id === id);

  let writing = Promise.resolve();
  /** The names and icons the desktop knows them by. */
  const putEntries = () => {
    const wanted = items.get().map((item) => ({
      id: windowId(item),
      name: item.name,
      exec: [`yore-${app}`, `${app}:play/${item.id}`],
      icon,
      ...(item.picture ? { picture: item.picture } : {}),
      menu: item.menu,
      categories: menuCategories(options.category ?? "game"),
      titled: true,
    }));
    writing = writing
      .then(() => entries.put(wanted))
      .catch((error: unknown) => {
        console.warn(`[${app}] the desktop does not know the games:`, String(error));
      });
    return writing;
  };
  const save = (next: readonly ShelfItem[]) => {
    items.set(next);
    writeLocalStorage(key, JSON.stringify(next.filter((item) => !isFixed(item.id))));
    if (fixed.length)
      writeLocalStorage(`${key}.fixed`, JSON.stringify(next.filter((item) => isFixed(item.id))));
    return putEntries();
  };

  /** Follows one that runs until it has ended. */
  function follow(id: string, over: Promise<unknown>) {
    running.set(new Set([...running.get(), id]));
    // The app has no window when a game is started from the Start menu.
    const release = getProc(app).keepAlive();
    const gone = over.finally(() => {
      const left = new Set(running.get());
      left.delete(id);
      running.set(left);
      release();
    });
    followed.set(id, gone);
  }
  // Those an earlier run of the app started.
  for (const item of items.get()) {
    const [unit] = runningGuests(guestPrefix(windowId(item)));
    if (unit) follow(item.id, watchGuest(unit, ended.signal));
  }
  void putEntries();

  const find = (id: string) => items.get().find((item) => item.id === id);

  /** Whether the emulator is there, asking to install it when it is not. */
  const ready = (parent?: DialogParent) =>
    wantPackages(options.packages, {
      purpose: options.purpose,
      signal: ended.signal,
      ...(parent ? { parent } : {}),
    });

  async function start(item: ShelfItem, parent?: DialogParent, file?: string): Promise<void> {
    const name = windowId(item);
    const bus = await connectDBus(sessionBusAddress()).catch(() => null);
    const token = bus ? await requestActivationToken(bus) : "";
    bus?.close();
    const names: Record<string, string> = {
      // What SDL, of any age and on any display, says its windows are.
      SDL_APP_ID: name,
      SDL_APP_NAME: item.name,
      SDL_VIDEO_WAYLAND_WMCLASS: name,
      SDL_VIDEO_X11_WMCLASS: name,
      ...(token ? { XDG_ACTIVATION_TOKEN: token } : {}),
    };
    const { command, folder, environment, apart, files, close, over } = await options.start(
      item,
      names,
      file,
    );
    const around = apart
      ? { ...sessionEnvironment(), ...soundEnvironment() }
      : { ...childEnvironment(process.env), ...names };
    const guest = await (async () => {
      try {
        // The desktop has its name before its window comes.
        await writing;
        return await startGuest({
          unit: guestUnit(name),
          description: item.name,
          command,
          folder,
          environment: { ...around, ...environment },
          ...(files ? { files } : {}),
        });
      } catch (error) {
        await over?.(false);
        throw error;
      } finally {
        close?.();
      }
    })();
    const began = performance.now();
    follow(
      item.id,
      guest.ended.then(async ({ code, said }) => {
        const started = !code || performance.now() - began > STARTED_MS;
        await over?.(started);
        if (started || ended.signal.aborted) return;
        await alertDialog(said || `It ended at once (${String(code)}).`, {
          title: `${item.name} did not start`,
          ...(parent ? { parent } : {}),
        });
      }),
    );
  }

  return {
    items: items as ReadSignal<readonly ShelfItem[]>,
    running: running as ReadSignal<ReadonlySet<string>>,
    isFixed,
    find,
    ready,
    /** Makes it hold `list`, which somebody else keeps. What the user chose
     *  for one that stays is kept. */
    hold(list: readonly ShelfItem[]) {
      const now = items.get();
      void save([
        ...now.filter((item) => isFixed(item.id)),
        ...list.map((item) => {
          const known = now.find(({ id }) => id === item.id);
          return known ? { ...known, place: item.place } : item;
        }),
      ]);
    },
    /** Adds one, and says its id. */
    add(item: Omit<ShelfItem, "id">): string {
      const id = freeId(
        item.name,
        items.get().map((each) => each.id),
      );
      void save([...items.get(), { ...item, id }]);
      return id;
    },
    change(id: string, change: Partial<Omit<ShelfItem, "id">>) {
      void save(items.get().map((item) => (item.id === id ? { ...item, ...change } : item)));
    },
    set(id: string, name: string, value: ShelfValue) {
      const item = find(id);
      if (item) this.change(id, { values: { ...item.values, [name]: value } });
    },
    remove(id: string) {
      void save(items.get().filter((item) => item.id !== id || isFixed(id)));
    },
    /** Starts one, once what it needs is there, with a file to open. One that
     *  runs is left alone: its window is there. */
    async play(id: string, parent?: DialogParent, file?: string): Promise<void> {
      const item = find(id);
      if (!item || running.get().has(id) || starting.has(id)) return;
      starting.add(id);
      const release = getProc(app).keepAlive();
      try {
        if (!(await ready(parent))) return;
        if (options.prepare && !(await options.prepare(parent))) return;
        await start(item, parent, file);
      } catch (error) {
        await alertDialog(errorText(error), {
          title: `${item.name} did not start`,
          ...(parent ? { parent } : {}),
        });
      } finally {
        starting.delete(id);
        release();
      }
    },
    /** Resolves once it has ended. */
    async stop(id: string): Promise<void> {
      for (const unit of runningGuests(guestPrefix(entryId(app, id)))) await stopGuest(unit);
      if (running.get().has(id)) await followed.get(id);
    },
    /** What was asked to be written is written. */
    settled: () => writing,
    dispose() {
      ended.abort();
    },
  };
}

export type Shelf = ReturnType<typeof openShelf>;
