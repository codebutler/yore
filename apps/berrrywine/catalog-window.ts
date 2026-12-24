// Berrrywine's main window: the catalog, whose programs are downloaded the first
// time they are run, and "Open…" for one of the user's own. What runs them, and
// what else is listed, is the app's.

import { showWindowGroup } from "../../sdk/system/windows.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import {
  chooseDocument,
  noteDocumentRecent,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";
import * as files from "../../sdk/system/files.ts";
import type { Command } from "../../sdk/gui/commands.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { ReadSignal } from "../../sdk/std/signal.ts";
import { WINE_DEMOS, WINE_DEMO_GROUPS, type WineDemo } from "./catalog.ts";
import { WINE_LOCAL_DEMOS, WINE_LOCAL_DEMO_GROUPS, withLocalExtraFiles } from "./catalog-local.ts";
import {
  buildDemosView,
  type DemoRow,
  type DemosViewHandle,
  type ListedProgram,
} from "./catalog-view.ts";
import { demoDir, exePath, installDemo, isInstalled, removeDemo } from "./demos-store.ts";
import type { WineEntry } from "./may-start.ts";

/** Upstream demos + Yore-local entries (PuTTY, mIRC, …). Locals first so Internet
 *  shows up near the top of the category rail. Upstream entries carry any files
 *  the desktop adds to them (Winamp's MIDI plug-in). */
const ALL_DEMOS: WineDemo[] = [...WINE_LOCAL_DEMOS, ...WINE_DEMOS.map(withLocalExtraFiles)];
const ALL_DEMO_GROUPS: string[] = [
  ...WINE_LOCAL_DEMO_GROUPS,
  ...WINE_DEMO_GROUPS.filter((g) => !WINE_LOCAL_DEMO_GROUPS.includes(g)),
];

/** Programs of the user's own, listed before the catalog's. */
export interface OwnPrograms<P extends ListedProgram> {
  /** What they are listed under. */
  readonly group: string;
  rows(): readonly DemoRow<P>[];
  run(program: P, from: Window): Promise<unknown>;
  remove(program: P, from: Window): Promise<unknown>;
}

export interface CatalogOptions<P extends ListedProgram = never> {
  /** Opens a program of the user's. */
  open(entry: WineEntry): Promise<void>;
  /** Starts one of the catalog's; false when the user would rather not. */
  start(demo: WineDemo, entry: WineEntry, say: (doing: string) => void): Promise<boolean>;
  /** Throws where files are not to be put in a program's folder: it has run
   *  there, and may have left a link that leads elsewhere. */
  mayFill?(folder: string): Promise<void>;
  /** After one of the catalog's was removed. */
  removed?(demo: WineDemo): Promise<void>;
  /** What “Open…” shows, besides programs and screen savers. */
  readonly alsoOpens?: readonly string[];
  /** Sees that work is finished before the app is gone. */
  own(work: Promise<unknown>): void;
  readonly programs?: OwnPrograms<P>;
  /** What a program is doing, where it is more than installed. */
  status?(demo: WineDemo): string | undefined;
  readonly actions?: (
    selected: ReadSignal<DemoRow<WineDemo | P> | null>,
    window: Window,
  ) => readonly Command[];
}

export function createCatalog<P extends ListedProgram = never>(options: CatalogOptions<P>) {
  type Listed = WineDemo | P;
  type View = DemosViewHandle<Listed>;
  const views = new Set<View>();
  const { programs: own } = options;
  const isDemo = (program: Listed): program is WineDemo => program.group !== own?.group;
  let busy = false;

  // The desktop's document dialog: programs only, with the programs run
  // lately on its Recent tab.
  const programs: DocumentCfg = {
    app: "berrrywine",
    appLabel: "Berrrywine",
    fileIcon: "px-wine",
    canCreate: false,
    fileAccept: [".exe", ".scr", ...(options.alsoOpens ?? [])].join(","),
    get startFolder() {
      return files.folder("home");
    },
    open: async (path) => {
      const entry = (await files.stat(path)) as WineEntry | null;
      if (!entry) return;
      noteDocumentRecent(programs, path);
      await options.open(entry);
    },
  };

  async function refreshView(view: View): Promise<void> {
    const demos: DemoRow<Listed>[] = await Promise.all(
      ALL_DEMOS.map(async (demo) => {
        const status = options.status?.(demo);
        const installed = await isInstalled(demo);
        return { demo, installed, ...(status !== undefined ? { status } : {}) };
      }),
    );
    view.handle.setRows([...(own?.rows() ?? []), ...demos]);
    const installed = demos.filter((row) => row.installed).length;
    view.handle.setStatus(
      `${String(demos.length)} programs · ${String(installed)} installed — double-click to run, or Open…`,
    );
  }

  async function run(view: View, program: Listed, from: Window): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      if (!isDemo(program)) {
        await own?.run(program, from);
        return;
      }
      if (!(await isInstalled(program))) {
        view.handle.setStatus(`Downloading ${program.label}…`);
        view.handle.setProgress(0);
        await options.mayFill?.(demoDir(program));
        await installDemo(program, ({ done, total, label }) => {
          view.handle.setProgress(Math.round((done / total) * 100));
          view.handle.setStatus(
            `Downloading ${program.label} — ${label} (${String(done)}/${String(total)})`,
          );
        });
        await refreshView(view);
      } else {
        // An install predating a catalog change is missing whatever the entry
        // gained since (new data files, or a corrected guest layout — Comic
        // Chat's ComicArt tree used to install flat). isInstalled() only proves
        // the exe is there, so top up the rest: installDemo skips every file
        // already present, making this a no-op for an up-to-date install.
        // Best-effort — a straggler must not block launching what IS installed.
        await (options.mayFill?.(demoDir(program)) ?? Promise.resolve())
          .then(() => installDemo(program))
          .catch(() => {});
      }
      const say = (doing: string) => {
        view.handle.setStatus(doing);
      };
      say(`Launching ${program.label}…`);
      const entry = (await files.stat(exePath(program))) as WineEntry | null;
      if (!entry) throw new Error("installed file vanished");
      const started = await options.start(program, entry, say);
      say(started ? `Launched ${program.label}` : `${program.label} was not started`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      view.handle.setStatus(`Failed: ${msg}`);
      await alertDialog(`Couldn’t get “${program.label}”: ${msg}`, {
        parent: from,
        title: "Berrrywine",
      });
    } finally {
      view.handle.setProgress(null);
      busy = false;
    }
  }

  async function remove(view: View, program: Listed, from: Window): Promise<void> {
    if (!isDemo(program)) await own?.remove(program, from);
    else {
      const ok = await confirmDialog(`Move “${program.label}” to the Trash?`, {
        parent: from,
        title: "Berrrywine",
        okLabel: "Move to Trash",
      });
      if (!ok) return;
      await removeDemo(program).catch(() => {});
      await options.removed?.(program);
    }
    await refreshView(view);
  }

  return {
    // Singleton catalog window (fixed instanceKey — mountWindow's cache dedups
    // concurrent opens and returns the existing window on re-launch).
    async show(): Promise<void> {
      const { win, value } = await mountToolkitInstanceWindow<View>(
        {
          app: "berrrywine",
          instanceKey: "berrrywine:catalog",
          title: "Berrrywine",
          label: "Berrrywine",
          minimized: true,
          width: 680,
          height: 460,
          minWidth: 480,
          minHeight: 300,
        },
        (window) => {
          window.title("Berrrywine");
          let built: View | undefined;
          const view = (): View => {
            if (!built) throw new Error("Wine catalog is not initialized");
            return built;
          };
          const { actions } = options;
          built = buildDemosView<Listed>(window, {
            groups: [...(own ? [own.group] : []), ...ALL_DEMO_GROUPS],
            onRun: (program) => run(view(), program, window),
            onRemove: (program) => remove(view(), program, window),
            onOpen: () => chooseDocument(programs, { parent: window }),
            ...(actions ? { actions: (selected) => actions(selected, window) } : {}),
          });
          return built;
        },
      );
      if (!views.has(value)) {
        views.add(value);
        win.onUnload(() => {
          views.delete(value);
          value.dispose();
        });
      }
      showWindowGroup(win);
      options.own(refreshView(value));
    },
    /** Lists again what may have changed. */
    refresh(): void {
      for (const view of views) options.own(refreshView(view));
    },
    dispose(): void {
      for (const view of views) view.dispose();
      views.clear();
    },
  };
}
