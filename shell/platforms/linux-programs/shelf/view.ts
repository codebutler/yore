// The window of a shelf: its games as icons at the left, the settings of the
// one that is picked at the right.
import {
  Box,
  Command,
  computed,
  Icon,
  IconGrid,
  Image,
  Menu,
  PropertyGrid,
  signal,
  SplitView,
  StatusBar,
  Text,
  effect,
  untrack,
  windowColor,
  type IconName,
  type PropertySection,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { openContextMenu } from "../../../../sdk/gui/menu.ts";
import { environmentOf } from "../../../../sdk/gui/environment.ts";
import { mountView } from "../../../../sdk/gui/view.ts";
import { alertDialog, confirmDialog, promptDialog } from "../../../../sdk/system/dialog.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { stat } from "../../../../sdk/system/files.ts";
import { openEntry } from "../../../../sdk/system/files/internal/file-opener.ts";
import type { Shelf, ShelfItem, ShelfValue } from "./shelf.ts";

export interface ShelfAdding {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  /** Asks what to add; the id of what was added, or null. */
  readonly run: (win: Window) => Promise<string | null>;
}

export interface ShelfViewOptions {
  readonly shelf: Shelf;
  /** The app's id: its commands are called by it. */
  readonly app: string;
  readonly icon: IconName;
  /** They are programs, not games. */
  readonly programs?: boolean;
  readonly adding: readonly ShelfAdding[];
  /** The settings of a game, in categories, and what they are if untouched. */
  settings(item: ShelfItem): readonly PropertySection[];
  readonly defaults: Readonly<Record<string, ShelfValue>>;
  /** Asked before one is removed; what of it goes along, a sentence. */
  removal(item: ShelfItem): string;
  /** After one was removed. */
  removed?(item: ShelfItem): Promise<void>;
  /** The folder it is in, to show; null for none. */
  folder(item: ShelfItem): string | null;
}

export interface ShelfView {
  readonly select: (id: string) => void;
  readonly dispose: () => void;
}

const NAME = ":name";
const MENU = ":menu";

export function buildShelfView(win: Window, options: ShelfViewOptions): ShelfView {
  const { shelf, app } = options;
  const { handle, dispose } = mountView(win, () => {
    const picked = signal<string | null>(shelf.items.get()[0]?.id ?? null);
    const item = computed(() => shelf.items.get().find(({ id }) => id === picked.get()) ?? null);
    const isRunning = computed(() => shelf.running.get().has(picked.get() ?? ""));
    const isOwn = computed(() => item.get() !== null && !shelf.isFixed(item.get()?.id ?? ""));

    /** Says what went wrong, on the window. */
    const tried = (work: Promise<unknown>) => {
      work.catch((error: unknown) => alertDialog(errorText(error), { parent: win }));
    };
    const command = (id: string, label: string, icon: IconName, run: () => unknown) =>
      new Command(`${app}.${id}`, label)
        .icon(icon)
        .group(options.programs ? "Program" : "Game")
        .onRun(() => {
          tried(Promise.resolve(run()));
        });
    const play = command("play", options.programs ? "Start" : "Play", "px-play", () =>
      shelf.play(picked.get() ?? "", win),
    )
      .bindVisible(computed(() => !isRunning.get()))
      .bindEnabled(computed(() => item.get() !== null));
    const stop = command("stop", "Stop", "px-stop", async () => {
      const now = item.get();
      if (!now) return;
      const agreed = await confirmDialog(`What was not saved in “${now.name}” is lost.`, {
        title: `Stop ${now.name}?`,
        okLabel: "Stop",
        parent: win,
      });
      if (agreed) await shelf.stop(now.id);
    }).bindVisible(isRunning);
    const adding = options.adding.map(({ id, label, icon, run }) =>
      command(id, label, icon, async () => {
        const added = await run(win);
        if (added !== null) picked.set(added);
      }),
    );
    const rename = command("rename", "Rename…", "px-pen-square", async () => {
      const now = item.get();
      if (!now) return;
      const name = await promptDialog("", {
        title: "Rename",
        defaultValue: now.name,
        okLabel: "Rename",
        parent: win,
      });
      if (name) shelf.change(now.id, { name });
    }).bindVisible(isOwn);
    const show = command("show-folder", "Show Folder", "px-folder", async () => {
      const now = item.get();
      const path = now && options.folder(now);
      const entry = path ? await stat(path) : null;
      if (!entry) throw new Error("Its folder is not there.");
      await openEntry(entry);
    }).bindVisible(
      computed(() => {
        const now = item.get();
        return now !== null && options.folder(now) !== null;
      }),
    );
    const remove = command("remove", "Remove…", "px-trash", async () => {
      const now = item.get();
      if (!now) return;
      if (shelf.running.get().has(now.id))
        throw new Error(`“${now.name}” is running. Stop it first.`);
      const agreed = await confirmDialog(options.removal(now), {
        title: `Remove ${now.name}?`,
        okLabel: "Remove",
        parent: win,
      });
      if (!agreed) return;
      shelf.remove(now.id);
      picked.set(shelf.items.get()[0]?.id ?? null);
      await options.removed?.(now);
    }).bindVisible(isOwn);
    const all = [play, stop, ...adding, rename, show, remove];
    for (const each of all) win.addCommand(each);
    win.titleCommands([...adding, rename, show, remove].map((each) => each.id));
    win.toolbar(
      [play, stop, ...adding].map((each) => each.id),
      {
        id: "main",
        labels: "icons-and-text",
      },
    );

    const grid = new IconGrid()
      .tileWidth(96)
      .gridAutoColumns(96)
      .gap(4)
      .p(8)
      .grow()
      .minH(0)
      .alignContent("start")
      .arrowKeys()
      .onSelectionChange((ids) => {
        if (ids[0] !== undefined) picked.set(ids[0]);
      })
      .onOpen((id) => {
        picked.set(id);
        tried(shelf.play(id, win));
      })
      .onTileContextMenu(({ id, x, y }) => {
        picked.set(id);
        const menu = new Menu();
        for (const each of [play, stop, rename, show, remove])
          if (each.isVisible()) menu.add(each.menuItem());
        openContextMenu(x, y, menu, environmentOf(win));
      });
    // Drawn again only for what a tile shows: a setting changes no tile.
    const tiles = computed(() =>
      JSON.stringify(
        shelf.items
          .get()
          .map(({ id, name, picture }) => [id, name, shelf.running.get().has(id), picture ?? null]),
      ),
    );
    effect(() => {
      const shown = JSON.parse(tiles.get()) as [string, string, boolean, string | null][];
      grid.clear();
      for (const [id, name, runs, picture] of shown) {
        const icon = new Box()
          .relative()
          .child(
            picture ? new Image().file(picture).w(32).h(32) : new Icon(options.icon).w(32).h(32),
          )
          .child(new Icon("play").w(12).h(12).absolute().right(-8).bottom(0).hidden(!runs));
        grid.tile(
          new Box()
            .flexCol()
            .items("center")
            .gap(4)
            .child(icon)
            .child(new Text(name).textAlign("center").wordBreak("break-word").maxW(88)),
          { id },
        );
      }
    });
    effect(() => {
      tiles.get();
      const now = picked.get();
      grid.value(now === null ? [] : [now]);
    });

    // Another game's rows, not those of the one whose value was just edited.
    const sections = computed<readonly PropertySection[]>(() => {
      const id = picked.get() ?? "";
      const now = untrack(() => shelf.find(id));
      if (!now) return [];
      return [
        {
          id: "game",
          specs: [
            {
              key: NAME,
              label: "Name",
              ...(shelf.isFixed(now.id)
                ? { kind: "readonly" as const }
                : { kind: "text" as const }),
            },
            {
              key: MENU,
              label: "In Start menu",
              kind: "boolean",
              description: "Starts it from the Start menu, without this window.",
            },
          ],
        },
        ...options.settings(now),
      ];
    });
    const properties = new PropertyGrid({ persistKey: `${app}.shelf` })
      .bindSections(sections)
      .bindDefaults(signal({ ...options.defaults, [MENU]: false }))
      .bindValues(
        computed(() => {
          const now = item.get();
          return now
            ? { ...options.defaults, ...now.values, [NAME]: now.name, [MENU]: now.menu }
            : {};
        }),
      )
      .onEdit(({ key, value, phase }) => {
        const now = item.get();
        if (!now || phase !== "commit") return;
        if (key === NAME) {
          if (typeof value === "string" && value.trim())
            shelf.change(now.id, { name: value.trim() });
        } else if (key === MENU) shelf.change(now.id, { menu: value === true });
        else shelf.set(now.id, key, value);
      })
      .grow()
      .minH(0);

    win
      .fill()
      .minH(0)
      .background(windowColor())
      .child(
        new SplitView(grid, new Box().flexCol().fill().minH(0).child(properties), {
          fixedPane: "b",
          defaultPx: 280,
          min: 200,
          max: 460,
          persistKey: `${app}.shelf`,
          secondaryLabel: "Settings",
        }),
      )
      .child(
        new StatusBar().child(
          new Text().style("inline").bindText(
            computed(() => {
              const now = item.get();
              if (!now) return "";
              if (isRunning.get())
                return `${now.name} is running. New settings count from its next start.`;
              return options.folder(now) ?? "";
            }),
          ),
        ),
      );
    return {
      root: win,
      select: (id: string) => {
        if (shelf.find(id)) picked.set(id);
      },
    };
  });
  return { select: handle.select, dispose };
}
