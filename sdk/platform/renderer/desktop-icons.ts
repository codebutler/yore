// Browser realization of the desktop icon capability.
//
// Desktop policy supplies values and actions; this module owns the icon
// hosts, pointer/HTML5 drag plumbing, selection, and geometry.  Nothing
// above the platform layer needs to know that the desktop happens to be a
// DOM surface.

import type { ExternalDropFile, GlyphSpec } from "./types.ts";
import { paintGlyph } from "./glyph-painter.ts";
import { wireDesktopMarquee } from "./desktop-marquee.ts";
import { DESKTOP_HOST_CLASS, DESKTOP_ICON_HOST_CLASS } from "./host-classes.ts";
type Dispose = () => void;

export interface DesktopArea {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopIconPosition {
  readonly x: number;
  readonly y: number;
}

export interface DesktopIconModel {
  readonly id: string;
  readonly name: string;
  readonly glyph: GlyphSpec | null;
  readonly isAlias: boolean;
  readonly isShared?: boolean;
  readonly isBuiltin: boolean;
  readonly position: DesktopIconPosition;
  readonly fixed?: boolean;
  readonly srcPath?: string | null;
  readonly folderDropPath?: string | null;
  readonly onOpen: () => void;
  readonly onContextMenu: (point: { readonly x: number; readonly y: number }) => void;
  readonly onReposition?: (position: DesktopIconPosition) => void;
  readonly onDrop?: (paths: readonly string[]) => void | Promise<void>;
  readonly onExternalDrop?: (files: readonly ExternalDropFile[]) => void | Promise<void>;
  readonly onGlyphUpgrade?: (apply: (spec: GlyphSpec) => void) => void;
}

export interface DesktopIconSurfaceOptions {
  readonly workingArea: () => DesktopArea;
  readonly clampPosition: (position: DesktopIconPosition, area: DesktopArea) => DesktopIconPosition;
  readonly snapPosition?: (position: DesktopIconPosition, area: DesktopArea) => DesktopIconPosition;
  readonly slotSize?: { readonly width: number; readonly height: number };
  readonly onDesktopDrop?: (
    paths: readonly string[],
    point: { readonly x: number; readonly y: number },
  ) => void | Promise<void>;
  readonly onExternalDrop?: (
    files: readonly ExternalDropFile[],
    point: { readonly x: number; readonly y: number },
  ) => void | Promise<void>;
  readonly onResize?: () => void;
}

export interface DesktopIconSurface {
  readonly element: boolean;
  render(models: readonly DesktopIconModel[]): void;
  setInset(area: DesktopArea): void;
  selectedId(): string | null;
  openSelected(): boolean;
  beginRename(id: string, onCommit: (value: string) => void | Promise<void>): void;
  handleKey(
    key: string,
    modifiers?: {
      readonly meta?: boolean;
      readonly ctrl?: boolean;
      readonly alt?: boolean;
      readonly shift?: boolean;
    },
  ): boolean;
  install(): Dispose;
}

export const DESKTOP_FILE_DRAG_TYPE = "application/x-grid-path";
export const DESKTOP_ICON_DRAG_TYPE = "application/x-grid-icon";
const DRAG_TYPE = DESKTOP_FILE_DRAG_TYPE;
const ICON_DRAG_TYPE = DESKTOP_ICON_DRAG_TYPE;
// Windows / taskbar / menus — not empty desktop. Wallpaper and the
// html-canvas screen host are intentionally absent: permanent hosts
// punch pointer-events through `.yore-desktop`, so an uncaught drop
// lands on those layers. Desktop icons are also absent — dropping on
// a non-folder tile is still a reposition, matching pre-#971.
const NON_DESKTOP_GUARD =
  ".yore-window, #yore-taskbar, #yore-start-menu, .yore-surface, .yore-context-menu, .yore-popup";

export function isDesktopVfsPath(path: string): boolean {
  const slash = path.lastIndexOf("/");
  return slash > 0 && path.slice(0, slash) === "/Home/Desktop";
}

export function isDesktopGridDrag(types: Iterable<string> | null | undefined): boolean {
  if (!types) return false;
  const list = Array.from(types);
  return list.includes(DRAG_TYPE) || list.includes(ICON_DRAG_TYPE);
}

// Uncaught drop on empty desktop: reposition the source icon.
// Paths already on /Home/Desktop, or the furniture MIME (PC), are
// presentation-only. Paths from elsewhere (Filer) are file imports
// and must not flip the reposition flag — Filer's dragend never
// consumes it.
export function shouldRepositionUncaughtDesktopDrop(
  types: Iterable<string> | null | undefined,
  paths: readonly string[],
): boolean {
  if (!types) return false;
  const list = Array.from(types);
  if (list.includes(ICON_DRAG_TYPE)) return true;
  return paths.length > 0 && paths.every(isDesktopVfsPath);
}

export function desktopIconPositionFromDrop(
  drop: DesktopIconPosition,
  grab: DesktopIconPosition,
  area: Pick<DesktopArea, "right" | "top">,
  width: number,
): DesktopIconPosition {
  return {
    x: Math.max(0, area.right - drop.x + grab.x - width),
    y: Math.max(0, drop.y - grab.y - area.top),
  };
}

export function desktopIconDropSlots(
  next: DesktopIconPosition,
  source: DesktopIconPosition,
  starts: readonly DesktopIconPosition[],
  clamp: (position: DesktopIconPosition) => DesktopIconPosition,
): DesktopIconPosition[] {
  if (!starts.length) return [clamp(next)];
  const dx = next.x - source.x;
  const dy = next.y - source.y;
  return starts.map((start) => clamp({ x: start.x + dx, y: start.y + dy }));
}

async function externalFiles(data: DataTransfer): Promise<ExternalDropFile[]> {
  const files: ExternalDropFile[] = [];
  for (const file of Array.from(data.files ?? [])) {
    files.push({
      name: file.name,
      mime: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
  }
  return files;
}

function paths(data: DataTransfer | null): string[] {
  const value = data?.getData(DRAG_TYPE) || "";
  return value.split("\n").filter(Boolean);
}

export function desktopIconSurface(options: DesktopIconSurfaceOptions): DesktopIconSurface {
  const root = document.querySelector(`.${DESKTOP_HOST_CLASS}`) as HTMLElement | null;
  let models = new Map<string, DesktopIconModel>();
  let selected = new Set<string>();
  let mounted: Array<{ readonly element: HTMLElement; dispose: Dispose }> = [];
  let installed = false;

  const placeOnGrid = (position: DesktopIconPosition, area: DesktopArea): DesktopIconPosition => {
    const clamped = options.clampPosition(position, area);
    return options.snapPosition ? options.snapPosition(clamped, area) : clamped;
  };

  const select = (id: string, additive = false): void => {
    if (!additive) selected.clear();
    selected.add(id);
    for (const item of mounted)
      item.element.classList.toggle("is-selected", selected.has(item.element.dataset.id || ""));
  };

  const selectMany = (ids: ReadonlySet<string>): void => {
    selected = new Set(ids);
    for (const item of mounted)
      item.element.classList.toggle("is-selected", selected.has(item.element.dataset.id || ""));
  };

  const wireDrag = (element: HTMLElement, model: DesktopIconModel): Dispose => {
    if (model.fixed) return () => {};
    element.draggable = true;
    let start: Array<{
      readonly model: DesktopIconModel;
      readonly right: number;
      readonly top: number;
    }> = [];
    let grabX = 0;
    let grabY = 0;
    const down = (event: Event): void => {
      const pointer = event as PointerEvent;
      const bounds = element.getBoundingClientRect();
      grabX = pointer.clientX - bounds.left;
      grabY = pointer.clientY - bounds.top;
      start =
        selected.has(model.id) && selected.size > 1
          ? [...models.values()]
              .filter((entry) => selected.has(entry.id))
              .map((entry) => ({
                model: entry,
                right: entry.position.x,
                top: entry.position.y,
              }))
          : [];
    };
    const dragstart = (event: Event): void => {
      const drag = event as DragEvent;
      if (!drag.dataTransfer) return;
      const selectedPaths =
        model.srcPath && selected.has(model.id) && selected.size > 1
          ? [...models.values()]
              .filter((entry) => selected.has(entry.id) && entry.srcPath)
              .map((entry) => entry.srcPath as string)
          : model.srcPath
            ? [model.srcPath]
            : [];
      drag.dataTransfer.effectAllowed = model.srcPath ? "copyMove" : "move";
      drag.dataTransfer.setData(
        model.srcPath ? DRAG_TYPE : ICON_DRAG_TYPE,
        model.srcPath ? selectedPaths.join("\n") : "1",
      );
      element.classList.add("dragging");
      for (const item of start) {
        if (item.model.id !== model.id) findElement(item.model.id)?.classList.add("dragging");
      }
      const bounds = element.getBoundingClientRect();
      activeReposition = {
        grab: { x: grabX, y: grabY },
        width: bounds.width,
        height: bounds.height,
        source: model.position,
        starts: start.length
          ? start.map((item) => ({ x: item.right, y: item.top }))
          : [model.position],
      };
    };
    const dragend = (): void => {
      hideDropSlots();
      activeReposition = null;
      element.classList.remove("dragging");
      for (const item of start) findElement(item.model.id)?.classList.remove("dragging");
      // Trust the drop event's point, not dragend's — some engines report
      // (0,0) on dragend even after a real drop (#53). Esc/cancel never
      // fires drop, so lastUncaughtDrop stays null and we stay put.
      const drop = lastUncaughtDrop;
      lastUncaughtDrop = null;
      if (!drop || !model.onReposition) return;
      const area = options.workingArea();
      const bounds = element.getBoundingClientRect();
      const next = placeOnGrid(
        desktopIconPositionFromDrop(drop, { x: grabX, y: grabY }, area, bounds.width),
        area,
      );
      if (start.length) {
        const dx = next.x - model.position.x;
        const dy = next.y - model.position.y;
        for (const item of start) {
          const position = placeOnGrid({ x: item.right + dx, y: item.top + dy }, area);
          item.model.onReposition?.(position);
          const node = findElement(item.model.id);
          if (node) {
            node.style.right = `${position.x}px`;
            node.style.top = `${position.y}px`;
          }
        }
      } else {
        element.style.right = `${next.x}px`;
        element.style.top = `${next.y}px`;
        model.onReposition(next);
      }
    };
    element.addEventListener("pointerdown", down);
    element.addEventListener("dragstart", dragstart);
    element.addEventListener("dragend", dragend);
    return () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("dragstart", dragstart);
      element.removeEventListener("dragend", dragend);
    };
  };

  let lastUncaughtDrop: { readonly x: number; readonly y: number } | null = null;
  let activeReposition: {
    readonly grab: DesktopIconPosition;
    readonly width: number;
    readonly height: number;
    readonly source: DesktopIconPosition;
    readonly starts: readonly DesktopIconPosition[];
  } | null = null;
  const findElement = (id: string): HTMLElement | null =>
    mounted.find((item) => item.element.dataset.id === id)?.element || null;

  const dropSlotHost = (): HTMLElement | null => {
    if (!root) return null;
    let host = root.querySelector<HTMLElement>('[data-yore-system="desktop-drop-slots"]');
    if (!host) {
      host = document.createElement("div");
      host.dataset.yoreSystem = "desktop-drop-slots";
      root.appendChild(host);
    }
    return host;
  };

  const hideDropSlots = (): void => {
    root?.querySelector('[data-yore-system="desktop-drop-slots"]')?.replaceChildren();
  };

  const showDropSlots = (positions: readonly DesktopIconPosition[]): void => {
    if (!activeReposition) return;
    const host = dropSlotHost();
    if (!host) return;
    while (host.children.length < positions.length) {
      const slot = document.createElement("div");
      slot.dataset.yoreSystem = "desktop-drop-slot";
      host.appendChild(slot);
    }
    while (host.children.length > positions.length) host.lastElementChild?.remove();
    const width = options.slotSize?.width ?? activeReposition.width;
    const height = options.slotSize?.height ?? activeReposition.height;
    positions.forEach((position, index) => {
      const slot = host.children[index] as HTMLElement;
      slot.style.right = `${position.x}px`;
      slot.style.top = `${position.y}px`;
      slot.style.width = `${width}px`;
      slot.style.height = `${height}px`;
    });
  };

  const wireDrop = (element: HTMLElement, model: DesktopIconModel): Dispose => {
    if (!model.folderDropPath && !model.onDrop) return () => {};
    const over = (event: Event): void => {
      const drag = event as DragEvent;
      const incoming = paths(drag.dataTransfer);
      const external = Boolean(model.onExternalDrop && drag.dataTransfer?.types.includes("Files"));
      if (
        (!incoming.length && !external) ||
        (model.folderDropPath && incoming.some((path) => path === model.id))
      )
        return;
      drag.preventDefault();
      if (drag.dataTransfer) drag.dataTransfer.dropEffect = model.onDrop ? "copy" : "move";
      element.classList.add("drop-target");
    };
    const leave = (): void => element.classList.remove("drop-target");
    const drop = (event: Event): void => {
      const drag = event as DragEvent;
      element.classList.remove("drop-target");
      const incoming = paths(drag.dataTransfer);
      if (incoming.length && model.onDrop) {
        if (model.folderDropPath && incoming.some((path) => path === model.id)) return;
        drag.preventDefault();
        drag.stopPropagation();
        void model.onDrop(incoming);
      } else if (model.onExternalDrop && drag.dataTransfer?.types.includes("Files")) {
        drag.preventDefault();
        drag.stopPropagation();
        void externalFiles(drag.dataTransfer).then((files) => model.onExternalDrop?.(files));
      }
    };
    element.addEventListener("dragover", over);
    element.addEventListener("dragleave", leave);
    element.addEventListener("drop", drop);
    return () => {
      element.removeEventListener("dragover", over);
      element.removeEventListener("dragleave", leave);
      element.removeEventListener("drop", drop);
    };
  };

  const surface: DesktopIconSurface = {
    element: Boolean(root),
    render(nextModels) {
      if (!root) return;
      selected = new Set([...selected].filter((id) => nextModels.some((model) => model.id === id)));
      models = new Map(nextModels.map((model) => [model.id, model]));
      for (const item of mounted) item.dispose();
      const slots = root.querySelector('[data-yore-system="desktop-drop-slots"]');
      root.replaceChildren();
      if (slots) root.appendChild(slots);
      mounted = nextModels.map((model) => {
        const element = document.createElement("div");
        element.classList.add(DESKTOP_ICON_HOST_CLASS);
        element.dataset.id = model.id;
        if (model.isBuiltin) {
          element.dataset.builtin = model.id;
          element.classList.add("is-builtin");
        } else element.dataset.path = model.id;
        element.style.right = `${model.position.x}px`;
        element.style.top = `${model.position.y}px`;
        element.title = model.name;
        const glyph = document.createElement("div");
        glyph.className = "yore-glyph yore-desktop-glyph";
        if (model.isAlias) glyph.classList.add("yore-alias-glyph");
        else if (model.isShared) glyph.classList.add("yore-shared-glyph");
        paintGlyph(glyph, model.glyph || "px-file");
        const label = document.createElement("div");
        label.dataset.role = "name";
        label.textContent = model.name;
        label.style.maxWidth = "88px";
        label.style.textAlign = "center";
        element.append(glyph, label);
        model.onGlyphUpgrade?.((spec) => {
          glyph.replaceChildren();
          paintGlyph(glyph, spec);
        });
        const click = (event: Event): void => {
          event.stopPropagation();
          select(model.id);
          if ((event as PointerEvent).pointerType === "touch") model.onOpen();
        };
        const context = (event: Event): void => {
          event.preventDefault();
          event.stopPropagation();
          select(model.id);
          const mouse = event as MouseEvent;
          model.onContextMenu({ x: mouse.clientX, y: mouse.clientY });
        };
        element.addEventListener("click", click);
        element.addEventListener("dblclick", (event) => {
          event.preventDefault();
          model.onOpen();
        });
        element.addEventListener("contextmenu", context);
        root.appendChild(element);
        return {
          element,
          dispose: () => {
            element.removeEventListener("click", click);
            element.removeEventListener("contextmenu", context);
          },
        };
      });
      // Wire after the complete set exists, so multi-drag can find siblings.
      for (const item of mounted) {
        const model = models.get(item.element.dataset.id || "");
        if (model) {
          const dragDispose = wireDrag(item.element, model);
          const dropDispose = wireDrop(item.element, model);
          const oldDispose = item.dispose;
          item.dispose = () => {
            dragDispose();
            dropDispose();
            oldDispose();
          };
        }
        if (selected.has(item.element.dataset.id || "")) item.element.classList.add("is-selected");
      }
    },
    setInset(area) {
      if (!root) return;
      root.style.inset = `${area.top}px ${window.innerWidth - area.right}px ${window.innerHeight - area.bottom}px ${area.left}px`;
    },
    selectedId() {
      return [...selected][0] || null;
    },
    openSelected() {
      const model = models.get([...selected][0] || "");
      if (!model) return false;
      model.onOpen();
      return true;
    },
    beginRename(id, onCommit) {
      const element = findElement(id);
      const label = element?.querySelector<HTMLElement>('[data-role="name"]');
      if (!label) return;
      const original = label.textContent || "";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "yore-tile-rename";
      input.value = original;
      input.style.width = `${label.getBoundingClientRect().width}px`;
      input.style.height = `${label.getBoundingClientRect().height}px`;
      label.replaceWith(input);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
      let done = false;
      const finish = (commit: boolean): void => {
        if (done) return;
        done = true;
        const value = input.value.trim();
        label.textContent = commit && value ? value : original;
        input.replaceWith(label);
        if (commit && value && value !== original) void onCommit(value);
      };
      input.addEventListener("blur", () => finish(true), { once: true });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        }
        if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      });
    },
    handleKey(key, modifiers = {}) {
      if (modifiers.meta || modifiers.ctrl || modifiers.alt || modifiers.shift) return false;
      if (!/^Arrow(Left|Right|Up|Down)$/.test(key)) return false;
      const items = [...models.values()];
      if (!items.length) return false;
      const current = models.get([...selected][0] || "");
      const direction = key.slice(5).toLowerCase();
      const currentElement = current ? findElement(current.id) : null;
      const currentBounds = currentElement?.getBoundingClientRect();
      let next: DesktopIconModel | undefined = items[0];
      if (current && currentBounds) {
        const cx = currentBounds.left + currentBounds.width / 2;
        const cy = currentBounds.top + currentBounds.height / 2;
        let score = Infinity;
        next = undefined;
        for (const item of items) {
          const element = findElement(item.id);
          if (!element || item.id === current.id) continue;
          const bounds = element.getBoundingClientRect();
          const dx = bounds.left + bounds.width / 2 - cx;
          const dy = bounds.top + bounds.height / 2 - cy;
          const candidate =
            direction === "right" && dx > 0
              ? dx + 3 * Math.abs(dy)
              : direction === "left" && dx < 0
                ? -dx + 3 * Math.abs(dy)
                : direction === "down" && dy > 0
                  ? dy + 3 * Math.abs(dx)
                  : direction === "up" && dy < 0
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
    },
    install() {
      if (!root || installed) return () => {};
      installed = true;
      const disposeMarquee = wireDesktopMarquee({
        root,
        items: () =>
          mounted.map((item) => ({ id: item.element.dataset.id || "", element: item.element })),
        select: selectMany,
      });
      const outside = (event: Event): void => {
        const target = event.target as HTMLElement | null;
        if (!target?.closest(`.${DESKTOP_ICON_HOST_CLASS}`)) {
          selected.clear();
          for (const item of mounted) item.element.classList.remove("is-selected");
        }
      };
      const dragover = (event: Event): void => {
        const drag = event as DragEvent;
        if (!drag.dataTransfer) return;
        const grid = isDesktopGridDrag(drag.dataTransfer.types);
        const files = drag.dataTransfer.types.includes("Files");
        if (!grid && !files) return;
        // Accept every grid drag (file + furniture) so drop fires and
        // the browser doesn't play the snap-back animation.
        drag.preventDefault();
        drag.dataTransfer.dropEffect = grid ? "move" : "copy";
        if (!activeReposition || !grid) return;
        const overDropTarget = Boolean(
          (drag.target as HTMLElement | null)?.closest(".yore-desktop-icon.drop-target"),
        );
        if (eventTargetIsChrome(drag) || overDropTarget) {
          hideDropSlots();
          return;
        }
        const area = options.workingArea();
        const next = placeOnGrid(
          desktopIconPositionFromDrop(
            { x: drag.clientX, y: drag.clientY },
            activeReposition.grab,
            area,
            activeReposition.width,
          ),
          area,
        );
        showDropSlots(
          desktopIconDropSlots(next, activeReposition.source, activeReposition.starts, (position) =>
            placeOnGrid(position, area),
          ),
        );
      };
      const drop = (event: Event): void => {
        const drag = event as DragEvent;
        if (!drag.dataTransfer) return;
        const grid = isDesktopGridDrag(drag.dataTransfer.types);
        const files = drag.dataTransfer.types.includes("Files");
        if (!grid && !files) return;
        // Suppress snap-back even when the drop hit chrome (window /
        // taskbar). Those drops stay cancelled; only empty desktop
        // (including the html-canvas wallpaper / screen host) repositions.
        if (grid) drag.preventDefault();
        if (eventTargetIsChrome(drag)) return;
        const incoming = paths(drag.dataTransfer);
        if (grid && shouldRepositionUncaughtDesktopDrop(drag.dataTransfer.types, incoming)) {
          lastUncaughtDrop = { x: drag.clientX, y: drag.clientY };
        }
        const imported = incoming.filter((path) => !isDesktopVfsPath(path));
        if (imported.length) {
          drag.preventDefault();
          drag.stopPropagation();
          void options.onDesktopDrop?.(imported, { x: drag.clientX, y: drag.clientY });
        } else if (!grid && files) {
          drag.preventDefault();
          drag.stopPropagation();
          void externalFiles(drag.dataTransfer).then((files) =>
            options.onExternalDrop?.(files, { x: drag.clientX, y: drag.clientY }),
          );
        }
      };
      document.addEventListener("pointerdown", outside);
      document.addEventListener("dragover", dragover);
      document.addEventListener("drop", drop);
      const resize = (): void => options.onResize?.();
      window.addEventListener("resize", resize);
      return () => {
        installed = false;
        hideDropSlots();
        activeReposition = null;
        disposeMarquee();
        document.removeEventListener("pointerdown", outside);
        document.removeEventListener("dragover", dragover);
        document.removeEventListener("drop", drop);
        window.removeEventListener("resize", resize);
      };
    },
  };
  return surface;
}

function eventTargetIsChrome(event: DragEvent): boolean {
  const target = event.target as HTMLElement | null;
  return Boolean(target?.closest(NON_DESKTOP_GUARD));
}
