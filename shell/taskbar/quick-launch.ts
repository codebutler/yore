import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Quick Launch strip — toolkit views over pinned alias entries.

import {
  list as vfsList,
  stat as vfsStat,
  patch as vfsPatch,
  remove as vfsRemove,
  resolveAlias,
  mkAlias as vfsMkAlias,
  watch as vfsWatch,
  type FileRecord,
} from "../../sdk/system/files.ts";

/** A pinned launcher alias: an alias record with its place in the strip. */
export interface LauncherRecord extends FileRecord {
  /** Sort key along the strip (gaps of 100). */
  ordinal?: number;
}
import { APPS, loadAppModule, openApp } from "../../sdk/system/apps.ts";
import { openEntry, type OpenableEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { glyphForEntry, glyphForApp, fileIconForGlyph } from "../../sdk/system/icons.ts";
import type { GlyphSpec } from "../../sdk/system/icons.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { isVertical, taskbarEdge } from "./edge.ts";
import { mediaConditionMatches, onMediaConditionChange } from "../../sdk/platform/preferences.ts";
import {
  Menu,
  Box,
  Glyph,
  accentColor,
  computed,
  each,
  effect,
  foregroundColor as fg,
  signal,
  type Signal,
  Style,
} from "../../sdk/gui/toolkit.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";

function openContextMenu(x: number, y: number, menu: Menu) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, menu, desktopEnvironment()));
}

const PIN_DIR = "/Home/Library/Launcher";
const REORDER_MIME = "application/x-yore-ql-reorder";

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

const appsById = APPS as Record<string, { label?: string } | undefined>;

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
async function reorder(srcPath: string, refPath: string, after: boolean): Promise<void> {
  if (srcPath === refPath) return;
  const entries = (await vfsList(PIN_DIR)) as PinEntry[];
  entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  const srcIdx = entries.findIndex((e) => e.path === srcPath);
  if (srcIdx < 0) return;
  const others = entries.filter((e) => e.path !== srcPath);
  const refIdx = others.findIndex((e) => e.path === refPath);
  if (refIdx < 0) return;
  const insertIdx = after ? refIdx + 1 : refIdx;
  if (insertIdx === srcIdx) return;
  const leftN = others[insertIdx - 1];
  const rightN = others[insertIdx];
  const leftOrd = leftN ? (leftN.ordinal ?? 0) : 0;
  const rightOrd = rightN ? (rightN.ordinal ?? leftOrd + 200) : leftOrd + 200;
  const newOrd = (leftOrd + rightOrd) / 2;
  if (newOrd - leftOrd < 1 || rightOrd - newOrd < 1) {
    const order = others.slice();
    order.splice(insertIdx, 0, entries[srcIdx]);
    let n = 100;
    for (const entry of order) {
      await vfsPatch<LauncherRecord>(entry.path, { ordinal: n });
      n += 100;
    }
    return;
  }
  await vfsPatch<LauncherRecord>(srcPath, { ordinal: newOrd });
}

// Check whether any pin already resolves to (or directly aliases) a target.
export async function isPinned(targetPath: string) {
  if (!targetPath) return false;
  const entries = (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
  for (const entry of entries) {
    if (entry.type !== "alias") continue;
    if (entry.target === targetPath) return true;
    try {
      const resolved = await resolveAlias(entry.path);
      if (resolved && resolved.path === targetPath) return true;
    } catch {
      /* broken — ignore */
    }
  }
  return false;
}

export async function pinToQuickLaunch(spec: {
  name?: string | null;
  target?: string | null;
  icon?: GlyphSpec | null;
  path?: string | null;
  label?: string | null;
}) {
  const target = spec.target || spec.path;
  if (!target) return;
  const baseName = (spec.name || spec.label || "Pin").replace(/\.(app|wp|sav)$/, "");
  const entries = (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
  const names = new Set(entries.map((e) => e.name));
  let name = baseName;
  let n = 2;
  while (names.has(name)) {
    name = baseName + " " + n;
    n++;
  }
  const maxOrd = entries.reduce((m, e) => Math.max(m, e.ordinal ?? 0), 0);
  try {
    await vfsMkAlias<LauncherRecord>(PIN_DIR + "/" + name, target, {
      ordinal: maxOrd + 100,
      icon: fileIconForGlyph(spec.icon || null),
    });
  } catch (err) {
    console.error("[quick-launch] pin failed:", err);
  }
}

export async function unpinFromQuickLaunch(pinPath: string) {
  try {
    await vfsRemove(pinPath);
  } catch (err) {
    console.error("[quick-launch] unpin failed:", err);
  }
}

export async function findPinByTarget(targetPath: string) {
  if (!targetPath) return null;
  const entries = (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
  for (const entry of entries) {
    if (entry.type !== "alias") continue;
    if (entry.target === targetPath) return entry.path;
    try {
      const resolved = await resolveAlias(entry.path);
      if (resolved && resolved.path === targetPath) return entry.path;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function createQuickLaunch(onLaunch: () => void): Box {
  type PinModel = {
    readonly path: string;
    readonly pin: Signal<PinEntry>;
    readonly resolved: Signal<PinResolution | null>;
    view: Box | null;
    leaving: boolean;
    leaveTimer: ReturnType<typeof setTimeout> | null;
  };
  const pins = new Map<string, PinModel>();
  const models = signal<PinModel[]>([]);
  const activeCount = signal(0);
  const bootstrapping = signal(true);
  const narrowViewport = signal(mediaConditionMatches("(max-width: 640px)"));
  let revision = 0;
  let disposed = false;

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
      return new Glyph(spec, {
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
    root.onClick(async (event) => {
      event.consume();
      if (model.leaving) return;
      onLaunch();
      const fresh = await freshPin(model.path);
      const resolved = fresh?.resolved;
      if (!resolved) return;
      if (resolved.appId && appsById[resolved.appId]) {
        void loadAppModule(resolved.appId).then((mod) => mod.show?.());
      } else {
        void openEntry(resolved.entry as OpenableEntry);
      }
    });
    widgetKernel(root).onContextPressEvent((event) => {
      const pinPath = model.path;
      const x = event.clientX;
      const y = event.clientY;
      void freshPin(pinPath).then((fresh) => {
        const resolved = fresh?.resolved;
        const menu = new Menu();
        if (resolved) {
          menu.add(
            new Menu("Open").onClick(() => {
              onLaunch();
              if (resolved.appId && appsById[resolved.appId]) void openApp(resolved.appId);
              else void openEntry(resolved.entry as OpenableEntry);
            }),
          );
          menu.add(new Menu().separator());
        }
        menu.add(new Menu("Unpin from Taskbar").onClick(() => void unpinFromQuickLaunch(pinPath)));
        openContextMenu(x, y, menu);
      });
      return { type: "consume" };
    });
    if (model.leaving) {
      root.motion(["width", "opacity", "marginRight"], 180, "ease-out").w(0).mR(-2).opacity(0);
    } else if (!bootstrapping.get()) {
      root.motion(["width", "opacity", "marginRight"], 180, "ease-out").w(0).mR(-2).opacity(0);
      queueMicrotask(() => {
        if (root.lifecycle === "disposed") return;
        root.w(size).mR(0).opacity(1);
      });
    }
    return root;
  };

  const rebuild = async (): Promise<void> => {
    const token = ++revision;
    const entries = ((await vfsList(PIN_DIR).catch(() => [])) as PinEntry[]).sort(
      (a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0),
    );
    const resolved = await Promise.all(
      entries.map(async (entry) => [entry, await resolvePin(entry)] as const),
    );
    if (disposed || token !== revision) return;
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
        if (model.leaveTimer) clearTimeout(model.leaveTimer);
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
      model.leaveTimer = setTimeout(() => {
        if (!model.leaving || disposed) return;
        pins.delete(model.path);
        model.leaveTimer = null;
        models.set(models.get().filter((item) => item !== model));
      }, 200);
    }

    // Keep each leaving model in the slot it occupied in the previous
    // rendered list. Active pins still take the freshly sorted VFS order;
    // inserting the leaving rows at their old indices prevents repeated VFS
    // notifications from dropping or shifting an in-flight exit.
    const ordered = active.slice();
    for (const model of leaving) {
      const oldIndex = previous.indexOf(model);
      ordered.splice(Math.min(oldIndex < 0 ? ordered.length : oldIndex, ordered.length), 0, model);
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
      if (!bootstrapping.get()) host.motion(["padding", "borderRight", "opacity"], 180, "ease-out");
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
      .onItemReorder(({ item: source, target, after }) => void reorder(source, target, after));
    return each(models, pinWidget, strip);
  });
  stripHost.own(
    effect(() => {
      const narrow = !isMobile() && narrowViewport.get();
      stripHost.w(narrow ? "100%" : "auto").minW(narrow ? 0 : "auto");
    }),
  );
  host.child(stripHost);
  host.own(onMediaConditionChange("(max-width: 640px)", (matches) => narrowViewport.set(matches)));
  const pinWatch = vfsWatch(PIN_DIR, () => void rebuild());
  host.own(() => pinWatch.cancel());
  host.own(() => {
    disposed = true;
    revision++;
    activeCount.set(0);
    for (const model of pins.values()) if (model.leaveTimer) clearTimeout(model.leaveTimer);
    pins.clear();
  });
  void rebuild().finally(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => bootstrapping.set(false)));
  });
  return host;
}
