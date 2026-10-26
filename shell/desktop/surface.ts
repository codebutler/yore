import { notify } from "../../sdk/system/notify.ts";
import { publishDesktopObstacle } from "../../sdk/system/wallpaper/internal/desktop-obstacles.ts";
import { IconGridLabel, commitIconGridLabelRename } from "../../sdk/gui/desktop.ts";
import { screensaverActive } from "../../sdk/system/screensaver/internal/active.ts";
import { desktopPictureProp } from "../../sdk/system/appearance/internal/desktop-picture.ts";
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
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
export type { DesktopIconModel } from "../../sdk/platform/renderer/desktop-icon-contract.ts";

export function desktopIconSurface(environment: UiEnvironment, options: DesktopIconSurfaceOptions) {
  const root = new Surface({ shadow: false, marker: "desktop", layer: "desktop" })
    .controlId("yore-desktop")
    .fixed()
    .inset(0)
    .pointerEvents("auto")
    .z(10)
    .noSelect();
  root.own(screensaverActive.on((active) => root.hidden(active)));
  const models = new Map<string, DesktopIconModel>();
  const views = new Map<string, { root: Box; label: IconGridLabel }>();
  let selected = new Set<string>();
  let disposed = false;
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

  function paintSelection() {
    for (const [id, view] of views) {
      const active = selected.has(id);
      widgetKernel(view.root)
        .semantics({ selected: active })
        .background(active ? accentColor(0.18) : transparentColor());
      if (active) view.root.outline(accentColor(0.55), 1, 0, "dashed");
      else view.root.noOutline();
    }
  }
  // Over a desktop picture each name sits on the desktop's own colour, as
  // Windows 95 drew icon labels over wallpaper, so it stays readable on any
  // photo; over the blueprint the names need no backing.
  function paintLabels() {
    const backed = desktopPictureProp.get() !== null;
    for (const { label } of views.values())
      label
        .background(backed ? Color.button.withOpacity(0.85) : transparentColor())
        .padX(backed ? 3 : 0);
  }
  root.own(desktopPictureProp.on(() => !disposed && paintLabels()));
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
      if (disposed || models.get(item.model.id) !== item.model) break;
      item.model.onReposition?.(position);
      if (!disposed && models.get(item.model.id) === item.model)
        views.get(item.model.id)?.root.right(position.x).top(position.y);
    }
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
      if (
        shouldRepositionUncaughtDesktopDrop(
          paths,
          itemId && models.has(itemId) ? itemId : undefined,
        )
      )
        lastUncaughtDrop = point;
      const imported = paths.filter((path) => !isDesktopVfsPath(path));
      if (imported.length) return options.onDesktopDrop?.(imported, point);
    },
    onExternalDropError: (error) =>
      notify(
        `Couldn’t read dropped files: ${error instanceof Error ? error.message : String(error)}`,
      ),
    onExternalDrop: options.onExternalDrop,
  });
  root.outsidePress(true).onOutsidePress(() => selectMany(new Set()));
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
    selected = new Set([...selected].filter((id) => nextModels.some((model) => model.id === id)));
    models.clear();
    for (const view of views.values()) {
      root.remove(view.root);
      view.root.dispose();
    }
    views.clear();
    for (const model of nextModels) {
      models.set(model.id, model);
      const glyph = new Icon(model.glyph || "px-file", {
        box: 32,
        icon: 28,
        overlay: 14,
        isAlias: model.isAlias,
        isShared: model.isShared,
      });
      const label = new IconGridLabel(model.name).maxW(88).textAlign("center");
      const tile = new Box("desktop-icon")
        .absolute()
        .right(model.position.x)
        .top(model.position.y)
        .w(88)
        .flexCol()
        .items("center")
        .gap(2)
        .p(4)
        .foreground(foregroundColor(0.85))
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
      tile.onClick((event) => {
        select(model.id);
        if (event.pointerType === "touch") model.onOpen();
        return { type: "stop-propagation" };
      });
      tile.onDoubleClick(() => {
        model.onOpen();
        return { type: "prevent-default" };
      });
      tile.onRightClick((event) => {
        select(model.id);
        model.onContextMenu({ x: event.x, y: event.y });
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
              `Couldn’t export selection: ${error instanceof Error ? error.message : String(error)}`,
            ),
          paths: () =>
            model.srcPath
              ? selected.has(model.id) && selected.size > 1
                ? [...models.values()]
                    .filter((item) => selected.has(item.id) && item.srcPath)
                    .map((item) => item.srcPath!)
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
          accepts: (paths) =>
            paths.length > 0 && !(model.folderDropPath && paths.includes(model.id)),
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
              `Couldn’t read dropped files: ${error instanceof Error ? error.message : String(error)}`,
            ),
          onExternalDrop: model.onExternalDrop
            ? (files) => {
                paintSelection();
                return model.onExternalDrop!(files);
              }
            : undefined,
        });
      }
      root.child(tile);
      views.set(model.id, { root: tile, label });
      model.onGlyphUpgrade?.((spec) => {
        if (tile.lifecycle !== "disposed") glyph.spec(spec);
      });
    }
    paintSelection();
    paintLabels();
  }
  function setInset(area: DesktopArea) {
    if (disposed) return;
    root.left(area.left).top(area.top).w(area.width).h(area.height);
  }
  function selectedId() {
    return [...selected][0] || null;
  }
  function openSelected() {
    const model = models.get(selectedId() || "");
    if (!model) return false;
    model.onOpen();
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
        const bounds = views.get(item.id)!.root.rect();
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
    handleKey,
    dispose,
    beginRename: (id: string, onCommit: (value: string) => void | Promise<void>) => {
      const label = views.get(id)?.label;
      if (label && !disposed) void commitIconGridLabelRename(label, onCommit, label.rect().width);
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
