// The original Quick Launch policy and widget, owned by one desktop session.
import { aliasTarget, isAliasEntry } from "../../sdk/system/files/internal/alias-entry.ts";
import { taskbarButton } from "./keyboard-button.ts";
import type { FileRecord } from "../../sdk/system/files.ts";
import type { AppVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import type { AppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import type { ReadSignal, Dispose } from "../../sdk/std/signal.ts";
import type { OpenableEntry } from "../../sdk/system/files/internal/file-opener.ts";
import type { GlyphSpec } from "../../sdk/platform/renderer/glyph-contract.ts";
import type { glyphForEntry, glyphForApp } from "../../sdk/system/icons.ts";
import { fileIconForGlyph } from "../../sdk/system/icons/policy.ts";
import { openContextMenu as showContextMenu, type MenuHandle } from "../../sdk/gui/menu.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";

/** A pinned launcher alias: an alias record with its place in the strip. */
export interface LauncherRecord extends FileRecord {
  /** Sort key along the strip (gaps of 100). */
  ordinal?: number;
}

export interface QuickLaunchDependencies {
  desktopEnvironment: () => UiEnvironment;
  vfs: Pick<
    AppVfs,
    "list" | "stat" | "patch" | "remove" | "resolveAlias" | "mkAlias" | "watch" | "appDataFolder"
  >;
  appsById: Readonly<Record<string, { label?: string } | undefined>>;
  loadAppModule: AppRuntime["loadAppModule"];
  openApp: (id: string) => unknown;
  openEntry: (entry: OpenableEntry) => unknown;
  glyphForEntry: typeof glyphForEntry;
  glyphForApp: typeof glyphForApp;
  isMobile: () => boolean;
  isVertical: (edge: string) => boolean;
  taskbarEdge: ReadSignal<"top" | "bottom" | "left" | "right">;
  isNarrowViewport: () => boolean;
  onNarrowViewportChange: (callback: (matches: boolean) => void) => Dispose;
  onError: (action: string, error: unknown) => void;
  /** Shows a pinned app that could not open (launch-alert.ts). */
  reportLaunchFailure: (app: { id: string; label: string }, error: unknown) => void;
}
import {
  Box,
  Icon,
  Text,
  accentColor,
  computed,
  each,
  effect,
  foregroundColor as fg,
  signal,
  type Signal,
  Menu,
  Style,
} from "../../sdk/gui/toolkit.ts";
import { itemAt } from "../../sdk/std/array.ts";

const REORDER_MIME = "application/x-yore-ql-reorder";

type MobileQuickLaunchBuilder = (onLaunch: () => void) => Box;
const mobileQuickLaunchBuilders = new WeakMap<Box, MobileQuickLaunchBuilder>();

/** Build a mobile Start-menu Quick Launch grid bound to the same reactive pin model
 *  as the hidden taskbar Quick Launch root. Returns null if `root` is not a Quick Launch host. */
export function createMobileQuickLaunchGridFor(root: Box, onLaunch: () => void): Box | null {
  return mobileQuickLaunchBuilders.get(root)?.(onLaunch) ?? null;
}

interface PinEntry {
  type?: string;
  name?: string;
  label?: string;
  path: string;
  icon?: GlyphSpec;
  target?: string;
  appId?: string;
  ordinal?: number;
}

interface PinResolution {
  entry: PinEntry;
  glyph: GlyphSpec | null;
  appId: string | null;
}

export function createQuickLaunchInstance(dependencies: QuickLaunchDependencies) {
  const {
    desktopEnvironment,
    appsById,
    loadAppModule,
    openApp,
    openEntry,
    glyphForEntry,
    glyphForApp,
    isMobile,
    isVertical,
    taskbarEdge,
    isNarrowViewport,
    onNarrowViewportChange,
    onError,
    reportLaunchFailure,
  } = dependencies;
  const {
    list: vfsList,
    stat: vfsStat,
    patch: vfsPatch,
    remove: vfsRemove,
    resolveAlias,
    mkAlias: vfsMkAlias,
    watch: vfsWatch,
  } = dependencies.vfs;
  // The Quick Launch pins: aliases in the launcher's own data folder.
  const pinDir = () => dependencies.vfs.appDataFolder("launcher");
  let retired = false;
  const readRetired = () => retired;
  const views = new Set<Box>();
  const initialReads: Promise<void>[] = [];
  const cleanupFailures: unknown[] = [];
  let contextMenu: MenuHandle | null = null;
  function assertLive() {
    if (retired) throw new Error("Quick Launch is disposed");
  }
  function openContextMenu(x: number, y: number, menu: Menu) {
    if (!retired) contextMenu = showContextMenu(x, y, menu, desktopEnvironment());
  }

  async function resolvePin(pinEntry: PinEntry): Promise<PinResolution | null> {
    try {
      const target = (await resolveAlias(pinEntry.path)) as PinEntry | null;
      if (!target) return null;
      const glyph = pinEntry.icon || glyphForApp(target.appId ?? "") || glyphForEntry(target);
      return { entry: target, glyph, appId: target.appId || null };
    } catch {
      return null;
    }
  }

  function tooltipFor(pinEntry: PinEntry): string {
    const name = pinEntry.label || pinEntry.name || "";
    return name.replace(/\.(app|wp|sav)$/, "");
  }

  async function freshPin(
    path: string,
  ): Promise<{ pin: PinEntry; resolved: PinResolution | null } | null> {
    const pin = (await vfsStat(path).catch(() => null)) as PinEntry | null;
    if (!pin) return null;
    return { pin, resolved: await resolvePin(pin) };
  }

  // Move `srcPath` so it lands before (or after) `refPath`, then give it an
  // ordinal between its new neighbors.
  async function reorder(
    srcPath: string,
    refPath: string,
    after: boolean,
    current: () => boolean,
  ): Promise<void> {
    if (srcPath === refPath) return;
    const entries = (await vfsList(pinDir())) as PinEntry[];
    entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
    const srcIdx = entries.findIndex((e) => e.path === srcPath);
    if (srcIdx < 0) return;
    const others = entries.filter((e) => e.path !== srcPath);
    const refIdx = others.findIndex((e) => e.path === refPath);
    if (refIdx < 0) return;
    const insertIdx = after ? refIdx + 1 : refIdx;
    if (insertIdx === srcIdx) return;
    const leftN = itemAt(others, insertIdx - 1);
    const rightN = itemAt(others, insertIdx);
    const leftOrd = leftN ? (leftN.ordinal ?? 0) : 0;
    const rightOrd = rightN ? (rightN.ordinal ?? leftOrd + 200) : leftOrd + 200;
    const newOrd = (leftOrd + rightOrd) / 2;
    if (newOrd - leftOrd < 1 || rightOrd - newOrd < 1) {
      const order = others.slice();
      const source = entries[srcIdx];
      if (!source) return;
      order.splice(insertIdx, 0, source);
      let n = 100;
      for (const entry of order) {
        if (retired || !current()) return;
        await vfsPatch<LauncherRecord>(entry.path, { ordinal: n });
        n += 100;
      }
      return;
    }
    if (retired || !current()) return;
    await vfsPatch<LauncherRecord>(srcPath, { ordinal: newOrd });
  }

  // Check whether any pin already resolves to (or directly aliases) a target.
  async function isPinned(targetPath: string) {
    if (!targetPath) return false;
    const entries = (await vfsList(pinDir()).catch(() => [])) as PinEntry[];
    for (const entry of entries) {
      if (!isAliasEntry(entry)) continue;
      if (aliasTarget(entry) === targetPath) return true;
      try {
        const resolved = await resolveAlias(entry.path);
        if (resolved && resolved.path === targetPath) return true;
      } catch {
        /* broken — ignore */
      }
    }
    return false;
  }

  async function pinToQuickLaunch(spec: {
    name?: string | null;
    target?: string | null;
    icon?: GlyphSpec | null;
    path?: string | null;
    label?: string | null;
  }) {
    assertLive();
    const target = spec.target || spec.path;
    if (!target) return;
    const baseName = (spec.name || spec.label || "Pin").replace(/\.(app|wp|sav)$/, "");
    const entries = (await vfsList(pinDir()).catch(() => [])) as PinEntry[];
    const names = new Set(entries.map((e) => e.name));
    let name = baseName;
    let n = 2;
    while (names.has(name)) {
      name = baseName + " " + String(n);
      n++;
    }
    const maxOrd = entries.reduce((m, e) => Math.max(m, e.ordinal ?? 0), 0);
    try {
      assertLive();
      await vfsMkAlias<LauncherRecord>(pinDir() + "/" + name, target, {
        ordinal: maxOrd + 100,
        icon: fileIconForGlyph(spec.icon || null),
      });
    } catch (err) {
      if (!retired) onError("Pin to Taskbar", err);
    }
  }

  async function unpinFromQuickLaunch(pinPath: string) {
    try {
      assertLive();
      await vfsRemove(pinPath);
    } catch (err) {
      if (!retired) onError("Unpin from Taskbar", err);
    }
  }

  async function findPinByTarget(targetPath: string) {
    if (!targetPath) return null;
    const entries = (await vfsList(pinDir()).catch(() => [])) as PinEntry[];
    for (const entry of entries) {
      if (!isAliasEntry(entry)) continue;
      if (aliasTarget(entry) === targetPath) return entry.path;
      try {
        const resolved = await resolveAlias(entry.path);
        if (resolved && resolved.path === targetPath) return entry.path;
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  function createQuickLaunch(onLaunch: () => void): Box {
    assertLive();
    const scheduler = desktopEnvironment().services.scheduler;
    type PinModel = {
      readonly path: string;
      readonly pin: Signal<PinEntry>;
      readonly resolved: Signal<PinResolution | null>;
      view: Box | null;
      leaving: boolean;
      leaveTimer: Dispose | null;
    };
    const pins = new Map<string, PinModel>();
    const models = signal<PinModel[]>([]);
    const activeCount = signal(0);
    const bootstrapping = signal(true);
    const narrowViewport = signal(isNarrowViewport());
    let revision = 0;
    let disposed = false;
    const readDisposed = () => disposed;
    let bootstrapFrame: Dispose | null = null;

    const makeModel = (entry: PinEntry): PinModel => ({
      path: entry.path,
      pin: signal(entry),
      resolved: signal<PinResolution | null>(null),
      view: null,
      leaving: false,
      leaveTimer: null,
    });

    const pinWidget = (model: PinModel): Box => {
      const size = isMobile() ? 24 : 18;
      const glyphSize = isMobile() ? 24 : 16;
      const broken = computed(() => !model.resolved.get());
      const root = new Box()
        .controlId(`quick-launch-pin-${model.path}`)
        .inlineFlex()
        .items("center")
        .justify("center")
        .w(size)
        .h(size)
        .overflow("hidden")
        .cursor("pointer")
        .foreground(fg(0.85))
        .motion(["width", "opacity", "marginRight"], 180, "ease-out")
        .hover(new Style().foreground(accentColor(0.95)).background(accentColor(0.08)))
        .bindSelected(broken)
        .selectedStyle(new Style().opacity(0.5))
        .reorderItem(model.path)
        .bindTooltip(computed(() => tooltipFor(model.pin.get())))
        .ariaLabel(tooltipFor(model.pin.get()));
      root.own(effect(() => root.ariaLabel(tooltipFor(model.pin.get()))));
      const glyph = bindWidget(() => {
        const spec = model.resolved.get()?.glyph;
        if (!spec) return new Box().w(12).h(12).border(fg(0.45), 1, "dashed");
        return new Icon(spec, {
          box: glyphSize,
          icon: glyphSize,
          overlay: 9,
          overlayOffset: -3,
          badge: 6,
          accent: 1,
        }).inheritForeground();
      })
        .inlineFlex()
        .items("center")
        .justify("center")
        .w(glyphSize)
        .h(glyphSize);
      root.child(glyph);
      model.view = root;
      root.own(() => {
        if (model.view === root) model.view = null;
      });
      const current = () => !disposed && !retired && root.lifecycle !== "disposed";
      const launch = async () => {
        if (disposed || retired || model.leaving) return;
        onLaunch();
        try {
          const fresh = await freshPin(model.path);
          if (!current()) return;
          const resolved = fresh?.resolved;
          if (!resolved) return;
          const appId = resolved.appId;
          if (appId && appsById[appId]) {
            // Loaded here, not through openApp, so disposal can drop the
            // show; a failure still gets the launch alert (launch-failure.ts).
            try {
              const mod = await loadAppModule(appId);
              if (!current()) return;
              await mod.show?.();
            } catch (error) {
              reportLaunchFailure({ id: appId, label: appsById[appId].label || appId }, error);
              throw error;
            }
          } else {
            await openEntry(resolved.entry as OpenableEntry);
          }
        } catch (error) {
          if (!readDisposed() && !readRetired()) onError("Open pin", error);
        }
      };
      root.onClick((event) => {
        event.consume();
        void launch();
      });
      taskbarButton(root, () => void launch());
      widgetKernel(root).onContextPressEvent((event) => {
        if (disposed || retired || model.leaving) return { type: "consume" };
        const pinPath = model.path;
        const x = event.clientX;
        const y = event.clientY;
        void freshPin(pinPath)
          .then((fresh) => {
            if (!current()) return;
            const resolved = fresh?.resolved;
            const menu = new Menu();
            if (resolved) {
              menu.add(
                new Menu("Open").onClick(async () => {
                  if (!current()) return;
                  onLaunch();
                  try {
                    if (resolved.appId && appsById[resolved.appId]) await openApp(resolved.appId);
                    else await openEntry(resolved.entry as OpenableEntry);
                  } catch (error) {
                    if (!readDisposed() && !readRetired()) onError("Open pin", error);
                  }
                }),
              );
              menu.add(new Menu().separator());
            }
            menu.add(
              new Menu("Unpin from Taskbar").onClick(() => {
                if (!disposed && !retired) void unpinFromQuickLaunch(pinPath);
              }),
            );
            openContextMenu(x, y, menu);
          })
          .catch((error: unknown) => {
            if (!disposed && !retired) onError("Pin menu", error);
          });
        return { type: "consume" };
      });
      if (model.leaving) {
        root.motion(["width", "opacity", "marginRight"], 180, "ease-out").w(0).mR(-2).opacity(0);
      } else if (!bootstrapping.get()) {
        root.motion(["width", "opacity", "marginRight"], 180, "ease-out").w(0).mR(-2).opacity(0);
        queueMicrotask(() => {
          if (!current()) return;
          root.w(size).mR(0).opacity(1);
        });
      }
      return root;
    };

    const mobilePinTile = (model: PinModel, onTileLaunch: () => void): Box => {
      const glyphSize = 28;
      const broken = computed(() => !model.resolved.get());
      const labelText = computed(() => tooltipFor(model.pin.get()));
      const tile = new Box()
        .controlId(`mobile-quick-launch-pin-${model.path}`)
        .flexCol()
        .items("center")
        .justify("center")
        .gap(4)
        .minW(44)
        .minH(60)
        .padX(4)
        .padY(6)
        .overflow("hidden")
        .cursor("pointer")
        .foreground(fg(0.85))
        .hover(new Style().foreground(accentColor(0.95)).background(accentColor(0.08)))
        .active(new Style().background(accentColor(0.18)))
        .bindSelected(broken)
        .selectedStyle(new Style().opacity(0.5))
        .bindTooltip(labelText)
        .ariaLabel(tooltipFor(model.pin.get()));
      tile.own(effect(() => tile.ariaLabel(labelText.get())));
      const glyph = bindWidget(() => {
        const spec = model.resolved.get()?.glyph;
        if (!spec) return new Box().w(16).h(16).border(fg(0.45), 1, "dashed");
        return new Icon(spec, {
          box: glyphSize,
          icon: glyphSize,
          overlay: 11,
          overlayOffset: -3,
          badge: 7,
          accent: 1,
        }).inheritForeground();
      })
        .inlineFlex()
        .items("center")
        .justify("center")
        .flexNone()
        .w(glyphSize)
        .h(glyphSize);
      const label = new Text()
        .style("inline")
        .bindText(labelText)
        .size(12)
        .lineHeight(1.15)
        .align("center")
        .wFull()
        .ellipsis()
        .nowrap();
      tile.children([glyph, label]);
      const current = () => !disposed && !retired && tile.lifecycle !== "disposed";
      const launch = async () => {
        if (disposed || retired || model.leaving) return;
        onTileLaunch();
        try {
          const fresh = await freshPin(model.path);
          if (readDisposed() || readRetired()) return;
          const resolved = fresh?.resolved;
          if (!resolved) return;
          const appId = resolved.appId;
          if (appId && appsById[appId]) {
            try {
              const mod = await loadAppModule(appId);
              if (readDisposed() || readRetired()) return;
              await mod.show?.();
            } catch (error) {
              reportLaunchFailure({ id: appId, label: appsById[appId].label || appId }, error);
              throw error;
            }
          } else {
            await openEntry(resolved.entry as OpenableEntry);
          }
        } catch (error) {
          if (!readDisposed() && !readRetired()) onError("Open pin", error);
        }
      };
      tile.onClick((event) => {
        event.consume();
        void launch();
      });
      taskbarButton(tile, () => void launch());
      widgetKernel(tile).onContextPressEvent((event) => {
        if (disposed || retired || model.leaving) return { type: "consume" };
        const pinPath = model.path;
        const x = event.clientX;
        const y = event.clientY;
        void freshPin(pinPath)
          .then((fresh) => {
            if (!current()) return;
            const resolved = fresh?.resolved;
            const menu = new Menu();
            if (resolved) {
              menu.add(
                new Menu("Open").onClick(async () => {
                  if (disposed || retired) return;
                  onTileLaunch();
                  try {
                    if (resolved.appId && appsById[resolved.appId]) await openApp(resolved.appId);
                    else await openEntry(resolved.entry as OpenableEntry);
                  } catch (error) {
                    if (!readDisposed() && !readRetired()) onError("Open pin", error);
                  }
                }),
              );
              menu.add(new Menu().separator());
            }
            menu.add(
              new Menu("Unpin from Taskbar").onClick(() => {
                if (!disposed && !retired) void unpinFromQuickLaunch(pinPath);
              }),
            );
            openContextMenu(x, y, menu);
          })
          .catch((error: unknown) => {
            if (!disposed && !retired) onError("Pin menu", error);
          });
        return { type: "consume" };
      });
      return tile;
    };

    const buildMobileGrid = (onTileLaunch: () => void): Box => {
      const activeModels = computed(() => models.get().filter((model) => !model.leaving));
      const container = new Box()
        .controlId("yore-mobile-quick-launch")
        .flexCol()
        .flexNone()
        .wFull()
        .padX(12)
        .padY(10)
        .borderBottom(accentColor(0.25))
        .background(accentColor(0.04))
        .bindVisible(computed(() => activeCount.get() > 0));
      const grid = new Box().flow("grid").gridColumns(4).gap(6).wFull();
      each(activeModels, (model) => mobilePinTile(model, onTileLaunch), grid);
      container.child(grid);
      return container;
    };

    const rebuild = async (): Promise<void> => {
      if (disposed || retired) return;
      const token = ++revision;
      const entries = ((await vfsList(pinDir()).catch(() => [])) as PinEntry[]).sort(
        (a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0),
      );
      const resolved = await Promise.all(
        entries.map(async (entry) => [entry, await resolvePin(entry)] as const),
      );
      if (readDisposed() || readRetired() || token !== revision) return;
      const previous = models.get();
      const next = new Set<string>();
      const active: PinModel[] = [];
      for (const [entry, result] of resolved) {
        next.add(entry.path);
        let model = pins.get(entry.path);
        if (!model) {
          model = makeModel(entry);
          pins.set(entry.path, model);
        }
        if (model.leaving) {
          model.leaving = false;
          model.leaveTimer?.();
          model.leaveTimer = null;
          model.view
            ?.motion(["width", "opacity", "marginRight"], 180, "ease-out")
            .w(isMobile() ? 24 : 18)
            .mR(0)
            .opacity(1);
        }
        model.pin.set(entry);
        model.resolved.set(result);
        active.push(model);
      }
      activeCount.set(active.length);

      const leaving = previous.filter((model) => !next.has(model.path));
      for (const model of leaving) {
        if (model.leaving) continue;
        model.leaving = true;
        void model.view
          ?.motion(["width", "opacity", "marginRight"], 180, "ease-out")
          .w(0)
          .mR(-2)
          .opacity(0);
        model.leaveTimer = scheduler.delay(200, () => {
          if (!model.leaving || disposed) return;
          pins.delete(model.path);
          model.leaveTimer = null;
          models.set(models.get().filter((item) => item !== model));
        });
      }

      // Keep each leaving model in the slot it occupied in the previous
      // rendered list. Active pins still take the freshly sorted VFS order;
      // inserting the leaving rows at their old indices prevents repeated VFS
      // notifications from dropping or shifting an in-flight exit.
      const ordered = active.slice();
      for (const model of leaving) {
        const oldIndex = previous.indexOf(model);
        ordered.splice(
          Math.min(oldIndex < 0 ? ordered.length : oldIndex, ordered.length),
          0,
          model,
        );
      }
      models.set(ordered);
    };

    const host = new Box()
      .controlId("yore-quick-launch")
      .inlineFlex()
      .items("center")
      .gap(2)
      .overflow("hidden")
      .flexNone();
    if (isMobile()) {
      // Mobile Quick Launch renders inside the Start menu's scrollable list,
      // never inside the clipped taskbar bar.
      host.hidden(true);
    }
    mobileQuickLaunchBuilders.set(host, buildMobileGrid);
    host.own(
      effect(() => {
        const active = activeCount.get() > 0;
        host.maxW(!isMobile() && narrowViewport.get() ? 84 : "none");
        host.padL(active ? 6 : 0).padR(active ? 6 : 0);
        if (active) host.borderRight(accentColor(0.35));
        else host.noBorder();
        host.opacity(active ? 1 : 0);
      }),
    );
    host.motion(["padding", "borderRight", "opacity"], 180, "ease-out");
    host.own(
      effect(() => {
        if (!bootstrapping.get())
          host.motion(["padding", "borderRight", "opacity"], 180, "ease-out");
      }),
    );
    const stripHost = bindWidget(() => {
      const vertical = isVertical(taskbarEdge.get());
      // The classic vertical taskbar keeps Quick Launch as one horizontal
      // icon strip. Only drag hit-testing follows the dock axis.
      const strip = new Box()
        .flexRow()
        .items("center")
        .gap(isMobile() ? 10 : 2)
        .reorderable({ axis: vertical ? "y" : "x", mime: REORDER_MIME })
        .onItemReorder(({ item: srcPath, target: refPath, after }) => {
          if (disposed || retired) return;
          void reorder(srcPath, refPath, after, () => !disposed).catch((error: unknown) => {
            if (!disposed && !retired) onError("Reorder pins", error);
          });
        });
      return each(models, pinWidget, strip);
    });
    stripHost.own(
      effect(() => {
        const narrow = !isMobile() && narrowViewport.get();
        stripHost.w(narrow ? "100%" : "auto").minW(narrow ? 0 : "auto");
      }),
    );
    host.child(stripHost);
    let stopMedia: Dispose = () => {};
    let stopWatch: Dispose = () => {};
    host.own(() => {
      disposed = true;
      revision++;
      views.delete(host);
      mobileQuickLaunchBuilders.delete(host);
      const cleanup = [
        bootstrapFrame,
        ...[...pins.values()].map((model) => model.leaveTimer),
        stopWatch,
        stopMedia,
      ];
      bootstrapFrame = null;
      pins.clear();
      for (const cancel of cleanup) {
        try {
          cancel?.();
        } catch (error) {
          cleanupFailures.push(error);
        }
      }
    });
    views.add(host);
    try {
      stopMedia = onNarrowViewportChange((matches) => {
        if (!disposed && !retired) narrowViewport.set(matches);
      });
      const pinWatch = vfsWatch(pinDir(), () => {
        void rebuild().catch((error: unknown) => {
          if (!disposed && !retired) onError("Read pins", error);
        });
      });
      stopWatch = () => {
        pinWatch.cancel();
      };
    } catch (error) {
      host.dispose();
      throw error;
    }
    const initialRead = rebuild()
      .catch((error: unknown) => {
        if (!disposed && !retired) onError("Read pins", error);
      })
      .finally(() => {
        if (disposed || retired) return;
        bootstrapFrame = scheduler.frame(() => {
          if (disposed || retired) return;
          bootstrapFrame = scheduler.frame(() => {
            bootstrapFrame = null;
            if (!disposed && !retired) bootstrapping.set(false);
          });
        });
      });
    initialReads.push(initialRead);
    return host;
  }

  function dispose() {
    if (retired) return;
    retired = true;
    const failures: unknown[] = [];
    for (const view of views) {
      try {
        view.dispose();
      } catch (error) {
        failures.push(error);
      }
    }
    views.clear();
    try {
      contextMenu?.close();
    } catch (error) {
      failures.push(error);
    }
    contextMenu = null;
    failures.push(...cleanupFailures.splice(0));
    if (failures.length) throw new AggregateError(failures, "Quick Launch disposal failed");
  }
  return {
    isPinned,
    pinToQuickLaunch,
    unpinFromQuickLaunch,
    findPinByTarget,
    createQuickLaunch,
    ready: () => Promise.all(initialReads).then(() => {}),
    dispose,
  };
}
