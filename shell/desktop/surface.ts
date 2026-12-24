import { notify } from "../../sdk/system/notify.ts";
import { publishDesktopObstacle } from "../../sdk/system/wallpaper/internal/desktop-obstacles.ts";
import {
  desktopPictureProp,
  pictureFor,
} from "../../sdk/system/appearance/internal/desktop-picture.ts";
import { readBlob } from "../../sdk/system/files.ts";
import { sampleImage, type ImageSample } from "../../sdk/platform/blob.ts";
import { IconGridLabel, commitIconGridLabelRename } from "../../sdk/gui/desktop.ts";
import { screensaverActive } from "../../sdk/system/screensaver/internal/active.ts";
// The desktop's existing icon, selection and drag behavior, expressed with the
// common toolkit. File/native input remains in the renderer's typed contracts.
import {
  Box,
  Color,
  Surface,
  Icon,
  accentColor,
  foregroundColor,
  transparentColor,
} from "../../sdk/gui/toolkit.ts";
import { SelectionMarquee } from "../../sdk/gui/desktop.ts";
import { ownScreens, primaryScreen, screenOf } from "../../sdk/platform/screens.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import type {
  DesktopArea,
  DesktopIconModel,
  DesktopIconPosition,
  DesktopIconSurfaceOptions,
} from "../../sdk/platform/renderer/desktop-icon-contract.ts";
import {
  desktopIconDropSlots,
  desktopIconPositionFromDrop,
  isDesktopVfsPath,
  shouldRepositionUncaughtDesktopDrop,
} from "./drag.ts";
import { desktopMarqueeRect, desktopMarqueeSelection } from "./marquee.ts";
import { lightInkForPicture } from "./contrast.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { pressOpens } from "../../sdk/gui/internal/press-opens.ts";
import { debugFlag } from "../../sdk/platform/perf-debug.ts";
export type { DesktopIconModel } from "../../sdk/platform/renderer/desktop-icon-contract.ts";

/** `desktopFolder` is the folder the desktop shows (`folder("desktop")`): a
 *  drop of entries already in it moves icons, anything else is imported. */
export function desktopIconSurface(
  environment: UiEnvironment,
  options: DesktopIconSurfaceOptions,
  desktopFolder: () => string,
) {
  // These callbacks retain their synchronous input replies, while the desktop
  // environment owns any native asynchronous work they launch.
  function ownIconCompletion(completion: unknown) {
    if (completion instanceof Promise) {
      const operation: Promise<unknown> = completion;
      environment.retirement.own(operation);
    }
  }
  const root = new Surface({ shadow: false, marker: "desktop", layer: "desktop" })
    .controlId("yore-desktop")
    .fixed()
    .inset(0)
    .pointerEvents("auto")
    .z(10)
    .noSelect()
    // The desktop is a place the focus can be, as on a Mac: a press on it or
    // an icon takes the keys from the window the user left (whose caret
    // stops drawing), and the arrows, Enter and Space then reach the icons.
    .takeFocusOnPress()
    .onFocusChange((focused) => {
      hasFocus = focused;
      if (focused) options.onFocusGained?.();
    });
  root.own(screensaverActive.on((active) => root.hidden(active)));
  const models = new Map<string, DesktopIconModel>();
  const views = new Map<
    string,
    {
      root: Box;
      glyph: Icon;
      label: IconGridLabel;
      lightInk: boolean;
      position: DesktopIconPosition;
    }
  >();
  const lightInkColor = Color.hex("#f5f8ff");
  const darkShadowColor = Color.hex("#10274b");
  const ink = (light: boolean) => (light ? lightInkColor : foregroundColor(0.85));
  const shadow = (light: boolean) => (light ? darkShadowColor : Color.button.withOpacity(0.9));
  let sampledPicture: { path: string; image: ImageSample } | null = null;
  let requestedPicturePath: string | null = null;
  let failedPicturePath: string | null = null;
  let pictureVersion = 0;
  let selected = new Set<string>();
  /** The icon that was given another name last: the id it had, and has then. */
  let renamed: { readonly from: string; readonly to: string } | null = null;
  let hasFocus = false;
  let disposed = false;
  const isDisposed = () => disposed;
  let installed = false;
  let stopResize = () => {};
  let marquee: SelectionMarquee | null = null;
  let marqueeStart: { x: number; y: number } | null = null;
  let marqueeAllowed = false;
  let dropEffect: "copy" | "move" = "move";
  let lastUncaughtDrop: { x: number; y: number } | null = null;
  let activeReposition: {
    model: DesktopIconModel;
    grab: DesktopIconPosition;
    width: number;
    height: number;
    starts: Array<{ model: DesktopIconModel; position: DesktopIconPosition }>;
  } | null = null;
  const slots = new Box().absolute().inset(0).z(1).noPointer();
  root.child(slots);

  function usesLightInk(model: DesktopIconModel, position = model.position): boolean {
    const appearance = environment.services.preferences.read();
    const picture = desktopPictureProp.get();
    if (!picture || failedPicturePath === requestedPicturePath)
      return appearance.colorScheme === "dark";
    if (!sampledPicture || sampledPicture.path !== requestedPicturePath) return true;
    const area = options.workingArea();
    // The picture as it is on the icons' screen, where there are several.
    const own = ownScreens();
    const screen =
      own.length > 1
        ? screenOf(primaryScreen(), own)
        : { left: 0, top: 0, ...environment.services.geometry.read() };
    return lightInkForPicture(
      sampledPicture.image,
      picture.fit,
      screen,
      {
        left: area.left + area.width - position.x - 88 - screen.left,
        top: area.top + position.y - screen.top,
        width: 88,
        height: 64,
      },
      appearance.palette.desktop.rgb,
      appearance.palette.foreground.rgb,
    );
  }

  function paintSelection() {
    for (const [id, view] of views) {
      const active = selected.has(id);
      widgetKernel(view.root)
        .semantics({ selected: active })
        .background(
          active
            ? view.lightInk
              ? lightInkColor.withOpacity(0.16)
              : accentColor(0.18)
            : transparentColor(),
        );
      if (active)
        view.root.outline(
          view.lightInk ? lightInkColor.withOpacity(0.9) : accentColor(0.7),
          1,
          0,
          "dashed",
        );
      else view.root.noOutline();
    }
  }
  function paintContrast() {
    if (disposed) return;
    let changed = false;
    for (const [id, view] of views) {
      const model = models.get(id);
      if (!model) continue;
      const next = usesLightInk(model, view.position);
      if (next === view.lightInk) continue;
      view.lightInk = next;
      view.root.foreground(ink(next));
      view.glyph.pictureShadow(shadow(next));
      view.label.textShadow(shadow(next), 1, 1, next ? 1 : 0.6);
      changed = true;
    }
    if (changed) paintSelection();
  }

  function refreshPicture() {
    if (disposed) return;
    const picture = desktopPictureProp.get();
    const scheme = environment.services.preferences.read().colorScheme;
    const path = picture ? pictureFor(picture, scheme) : null;
    if (path === requestedPicturePath) {
      paintContrast();
      return;
    }
    requestedPicturePath = path;
    sampledPicture = null;
    failedPicturePath = null;
    const version = ++pictureVersion;
    paintContrast();
    if (!path) return;
    void readBlob(path)
      .then((blob) => sampleImage(blob, 256))
      .then((image) => {
        if (disposed || version !== pictureVersion) return;
        sampledPicture = { path, image };
        paintContrast();
      })
      .catch(() => {
        if (disposed || version !== pictureVersion) return;
        failedPicturePath = path;
        paintContrast();
      });
  }
  root.own(desktopPictureProp.on(refreshPicture));
  root.own(environment.services.preferences.subscribe(refreshPicture));
  root.own(environment.services.geometry.subscribe(paintContrast));
  function select(id: string) {
    selected = new Set([id]);
    paintSelection();
  }
  function selectMany(ids: ReadonlySet<string>) {
    selected = new Set(ids);
    paintSelection();
  }
  const placeOnGrid = (position: DesktopIconPosition, area: DesktopArea) => {
    const clamped = options.clampPosition(position, area);
    return options.snapPosition ? options.snapPosition(clamped, area) : clamped;
  };
  function hideDropSlots() {
    const previous = [...slots.childNodes];
    slots.replaceChildren([]);
    for (const child of previous) child.dispose();
  }
  function endDrag() {
    hideDropSlots();
    const active = activeReposition;
    activeReposition = null;
    for (const view of views.values()) view.root.opacity(1);
    const drop = lastUncaughtDrop;
    lastUncaughtDrop = null;
    if (!drop || !active || disposed) return;
    const area = options.workingArea();
    const next = placeOnGrid(
      desktopIconPositionFromDrop(drop, active.grab, area, active.width),
      area,
    );
    const dx = next.x - active.model.position.x;
    const dy = next.y - active.model.position.y;
    for (const item of active.starts) {
      const position = placeOnGrid({ x: item.position.x + dx, y: item.position.y + dy }, area);
      if (isDisposed() || models.get(item.model.id) !== item.model) break;
      ownIconCompletion(item.model.onReposition?.(position));
      if (!isDisposed() && models.get(item.model.id) === item.model) {
        const view = views.get(item.model.id);
        if (view) {
          view.position = position;
          view.root.right(position.x).top(position.y);
        }
      }
    }
    paintContrast();
  }
  function showDropSlots(point: DesktopIconPosition) {
    const active = activeReposition;
    if (!active) return;
    const area = options.workingArea();
    const next = placeOnGrid(
      desktopIconPositionFromDrop(point, active.grab, area, active.width),
      area,
    );
    const positions = desktopIconDropSlots(
      next,
      active.model.position,
      active.starts.map((item) => item.position),
      (pos) => placeOnGrid(pos, area),
    );
    hideDropSlots();
    slots.replaceChildren(
      positions.map((position) =>
        new SelectionMarquee()
          .right(position.x)
          .top(position.y)
          .w(options.slotSize?.width ?? active.width)
          .h(options.slotSize?.height ?? active.height),
      ),
    );
  }
  widgetKernel(root).fileDropTarget({
    accepts: (paths, itemId) => paths.length > 0 || (!!itemId && models.has(itemId)),
    get dropEffect() {
      return dropEffect;
    },
    onOver: (paths, point, itemId) => {
      dropEffect = paths.length || itemId ? "move" : "copy";
      showDropSlots(point);
    },
    onLeave: hideDropSlots,
    onDrop: (paths, point, itemId) => {
      if (disposed) return;
      const desktop = desktopFolder();
      if (
        shouldRepositionUncaughtDesktopDrop(
          paths,
          desktop,
          itemId && models.has(itemId) ? itemId : undefined,
        )
      )
        lastUncaughtDrop = point;
      const imported = paths.filter((path) => !isDesktopVfsPath(path, desktop));
      if (imported.length) return options.onDesktopDrop?.(imported, point);
    },
    onExternalDropError: (error) =>
      notify(
        `Couldn’t read these files: ${error instanceof Error ? error.message : String(error)}`,
      ),
    onExternalDrop: options.onExternalDrop,
  });
  root.outsidePress(true).onOutsidePress(() => {
    selectMany(new Set());
  });
  root.onPointer((event) => {
    if (event.phase === "down") marqueeAllowed = event.button === 0;
  });
  root.onDrag((event) => {
    if (event.id !== root.id || disposed) return;
    if (event.phase === "start") {
      if (!marqueeAllowed) return;
      marqueeStart = { x: event.clientX, y: event.clientY };
      selectMany(new Set());
    } else if (event.phase === "move" && marqueeStart) {
      if (
        !marquee &&
        Math.hypot(event.clientX - marqueeStart.x, event.clientY - marqueeStart.y) < 3
      )
        return;
      if (!marquee) {
        marquee = new SelectionMarquee();
        root.child(marquee);
      }
      const frame = desktopMarqueeRect(marqueeStart, { x: event.clientX, y: event.clientY });
      const bounds = root.rect();
      marquee.frame(frame.left - bounds.left, frame.top - bounds.top, frame.width, frame.height);
      selectMany(
        desktopMarqueeSelection(
          frame,
          [...views].map(([id, view]) => ({ id, bounds: view.root.rect() })),
        ),
      );
    } else if (event.phase === "end" || event.phase === "cancel") {
      if (marquee) {
        root.remove(marquee);
        marquee.dispose();
        marquee = null;
      }
      marqueeStart = null;
    }
    return { type: "prevent-default" };
  });

  function render(nextModels: readonly DesktopIconModel[]) {
    if (disposed) return;
    lastUncaughtDrop = null;
    endDrag();
    const ids = new Set(nextModels.map(({ id }) => id));
    if (renamed && ids.has(renamed.to) && !ids.has(renamed.from)) {
      if (selected.has(renamed.from)) selected.add(renamed.to);
      renamed = null;
    }
    selected = new Set([...selected].filter((id) => ids.has(id)));
    models.clear();
    for (const view of views.values()) {
      root.remove(view.root);
      view.root.dispose();
    }
    views.clear();
    for (const model of nextModels) {
      models.set(model.id, model);
      // Keep symbol and name the same tone over the desktop background.
      const lightInk = usesLightInk(model);
      const glyph = new Icon(model.glyph || "px-file", {
        box: 32,
        icon: 28,
        overlay: 14,
        isAlias: model.isAlias,
        isShared: model.isShared,
        shadow: shadow(lightInk),
      }).inheritForeground();
      const label = new IconGridLabel(model.name)
        .maxW(88)
        .wordBreak("break-word")
        .textAlign("center")
        .textShadow(shadow(lightInk), 1, 1, lightInk ? 1 : 0.6);
      const tile = new Box("desktop-icon")
        .absolute()
        .right(model.position.x)
        .top(model.position.y)
        .w(88)
        .flexCol()
        .items("center")
        .gap(2)
        .p(4)
        .foreground(ink(lightInk))
        .uiFont()
        .size(13)
        .letterSpacing(0.03)
        .pointerEvents("auto")
        .noDrag()
        .tooltip(model.name)
        .ariaLabel(model.name)
        .children([glyph, label]);
      // Interactive wallpapers keep clear of the icons.
      tile.own(publishDesktopObstacle("icon", tile));
      // One press handler opens it, so a touch double-tap (whose second tap
      // is also a double-click) cannot open it twice.
      tile.onClick((event) => {
        select(model.id);
        const opens = pressOpens(event);
        // `localStorage["yore.desktop.openDebug"]="1"`: every press on a
        // desktop icon, and whether it opened the icon.
        if (debugFlag("yore.desktop.openDebug"))
          console.log(
            `[desktop-open] ${model.id}`,
            JSON.stringify({ pointerType: event.pointerType, clickCount: event.clickCount, opens }),
          );
        if (!opens) return { type: "stop-propagation" };
        ownIconCompletion(model.onOpen());
        return { type: "consume" };
      });
      tile.onRightClick((event) => {
        select(model.id);
        ownIconCompletion(model.onContextMenu({ x: event.x, y: event.y }));
        return { type: "consume" };
      });
      let grab = { x: 0, y: 0 };
      if (!model.fixed) {
        tile.onPointer((event) => {
          if (event.phase === "down")
            grab = { x: event.clientX - event.bounds.left, y: event.clientY - event.bounds.top };
        });
        widgetKernel(tile).fileDragSource({
          prepareExport: model.prepareExport,
          onExportError: (error) =>
            notify(
              `Couldn’t drag out these files: ${error instanceof Error ? error.message : String(error)}`,
            ),
          paths: () =>
            model.srcPath
              ? selected.has(model.id) && selected.size > 1
                ? [...models.values()]
                    .filter(
                      (item): item is DesktopIconModel & { srcPath: string } =>
                        selected.has(item.id) && !!item.srcPath,
                    )
                    .map((item) => item.srcPath)
                : [model.srcPath]
              : [],
          ...(model.isBuiltin ? { itemId: model.id } : {}),
          onStart: () => {
            lastUncaughtDrop = null;
            const bounds = tile.rect();
            const starts =
              selected.has(model.id) && selected.size > 1
                ? [...models.values()].filter((item) => selected.has(item.id))
                : [model];
            activeReposition = {
              model,
              grab,
              width: bounds.width,
              height: bounds.height,
              starts: starts.map((item) => ({ model: item, position: item.position })),
            };
            for (const item of starts) views.get(item.id)?.root.opacity(0.5);
          },
          onEnd: endDrag,
        });
      }
      if (model.folderDropPath || model.onDrop) {
        widgetKernel(tile).fileDropTarget({
          into: model.folderDropPath ?? model.id,
          accepts: (paths) =>
            // Not itself, moved by less than its own width.
            paths.length > 0 && !paths.includes(model.id),
          dropEffect: model.onDrop ? "copy" : "move",
          onOver: () => {
            hideDropSlots();
            tile.background(accentColor(0.28)).outline(accentColor(0.8), 1, 0, "dashed");
          },
          onLeave: paintSelection,
          onDrop: (paths, point) => {
            paintSelection();
            return model.onDrop?.(paths, point);
          },
          onExternalDropError: (error) =>
            notify(
              `Couldn’t read these files: ${error instanceof Error ? error.message : String(error)}`,
            ),
          onExternalDrop: model.onExternalDrop
            ? (files) => {
                paintSelection();
                if (!model.onExternalDrop)
                  throw new Error(`Desktop icon ${model.id} lost its external drop handler`);
                return model.onExternalDrop(files);
              }
            : undefined,
        });
      }
      root.child(tile);
      views.set(model.id, { root: tile, glyph, label, lightInk, position: model.position });
      model.onGlyphUpgrade?.((spec) => {
        if (tile.lifecycle !== "disposed") glyph.spec(spec);
      });
    }
    paintSelection();
  }
  function setInset(area: DesktopArea) {
    if (disposed) return;
    root.left(area.left).top(area.top).w(area.width).h(area.height);
    paintContrast();
  }
  function selectedId() {
    return [...selected][0] || null;
  }
  function openSelected() {
    const model = models.get(selectedId() || "");
    if (!model) return false;
    ownIconCompletion(model.onOpen());
    return true;
  }
  function handleKey(
    key: string,
    modifiers: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {},
  ) {
    if (
      modifiers.meta ||
      modifiers.ctrl ||
      modifiers.alt ||
      modifiers.shift ||
      !/^Arrow(Left|Right|Up|Down)$/.test(key)
    )
      return false;
    const items = [...models.values()];
    if (!items.length) return false;
    const current = models.get(selectedId() || "");
    const currentBounds = current ? views.get(current.id)?.root.rect() : null;
    let next: DesktopIconModel | undefined = items[0];
    if (current && currentBounds) {
      const cx = currentBounds.left + currentBounds.width / 2,
        cy = currentBounds.top + currentBounds.height / 2;
      let score = Infinity;
      next = undefined;
      for (const item of items) {
        if (item.id === current.id) continue;
        const view = views.get(item.id);
        if (!view) throw new Error(`Desktop icon ${item.id} has no rendered view`);
        const bounds = view.root.rect();
        const dx = bounds.left + bounds.width / 2 - cx,
          dy = bounds.top + bounds.height / 2 - cy;
        const candidate =
          key === "ArrowRight" && dx > 0
            ? dx + 3 * Math.abs(dy)
            : key === "ArrowLeft" && dx < 0
              ? -dx + 3 * Math.abs(dy)
              : key === "ArrowDown" && dy > 0
                ? dy + 3 * Math.abs(dx)
                : key === "ArrowUp" && dy < 0
                  ? -dy + 3 * Math.abs(dx)
                  : Infinity;
        if (candidate < score) {
          score = candidate;
          next = item;
        }
      }
    }
    if (next) select(next.id);
    return true;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    lastUncaughtDrop = null;
    activeReposition = null;
    models.clear();
    views.clear();
    try {
      stopResize();
    } finally {
      root.dispose();
    }
  }
  setInset(options.workingArea());
  try {
    root.open(environment);
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    root,
    render,
    setInset,
    selectedId,
    openSelected,
    /** Whether the desktop holds the keyboard focus. */
    hasFocus: () => hasFocus,
    handleKey,
    dispose,
    beginRename: (
      id: string,
      onCommit: (value: string) => void | Promise<void>,
      folder: boolean,
      idOf: (name: string) => string,
    ) => {
      const label = views.get(id)?.label;
      const commit = (name: string) => {
        renamed = { from: id, to: idOf(name) };
        return onCommit(name);
      };
      if (label && !disposed)
        void commitIconGridLabelRename(label, commit, { width: label.rect().width, folder });
    },
    install() {
      if (disposed || installed) return () => {};
      installed = true;
      stopResize = environment.services.geometry.subscribe(() => {
        if (!disposed) options.onResize?.();
      });
      return dispose;
    },
  };
}
