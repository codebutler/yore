// ListView — virtualized list/grid (spec §Widget catalog; Phase-2 plan Task 9;
// spec §Lessons #3: virtualization is a primitive, replacing v1's
// document.createElement loops). HOST REALM (pc-ui-dom): it owns a scrolling
// container + a scrollTop/viewport signal, so it needs the realized node + a
// scroll listener. Renders ONLY the visible window of items (computeListWindow /
// computeGridWindow) into the scroller; a signal-driven accessor child re-windows
// reactively on scroll, viewport resize, OR an items change.
//
// items may be a plain array OR an accessor `() => T[]` (for live data —
// FolderView passes a vfs-backed accessor so the list re-windows when entries
// change). renderItem(item, index) returns the cell widget (e.g. a ListTile).
//
// DEFERRED (noted): `tail` (auto-pin to bottom on append — shouldPinTail is
// ready in list-window.ts) and `reorderable` + onReorder (pointer DnD).
import { createSignal } from "/vendor/solid/solid.mjs";
import { Box } from "/js/lib/pc-ui/primitives.ts";
import { computeListWindow, computeGridWindow } from "/js/lib/pc-ui-dom/list-window.ts";
import { setMountHook } from "/js/lib/pc-ui-dom/host-hooks.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/lib/pc-ui/types.ts";

// List-row chrome — replicates v1's cb-table tbody row look (css/cb-table.css):
//   tbody tr               { border-bottom: 1px solid rgb(var(--c-accent) / 0.12); }
//   tbody tr:nth-child(odd){ background:     rgb(var(--c-accent) / 0.04); }
//   tbody tr:hover         { background:     rgb(var(--c-accent) / 0.1); cursor: pointer; }
// Striping keys off the ITEM index (not :nth-child — rows are virtualized, so DOM
// order ≠ item order): index 0 is v1's first tbody row, which is 1-indexed `odd`
// → tinted. Token-only colors that flip with the theme; the hover cursor uses the
// cursor var (no bare keyword). The selected wash lives on the item the caller
// renders (ListTile's [data-selected] 0.18), not on this wrapper.
function listRowStyle(index: number): StyleObject {
  return {
    borderBottom: "1px solid rgb(var(--c-accent) / 0.12)",
    ...(index % 2 === 0 ? { background: "rgb(var(--c-accent) / 0.04)" } : {}),
    "&:hover": {
      background: "rgb(var(--c-accent) / 0.1)",
      cursor: "var(--cursor-pointer)",
    },
  };
}

export interface ListViewProps<T> {
  items: T[] | (() => T[]);
  layout?: "list" | "grid";
  // list: row height (px). grid: cell box.
  itemHeight?: number;
  cellWidth?: number;
  cellHeight?: number;
  renderItem: (item: T, index: number) => WidgetTree;
  overscan?: number;
  style?: StyleObject;
}

export function ListView<T>(props: ListViewProps<T>): ElementSpec {
  const layout = props.layout ?? "list";
  const itemHeight = props.itemHeight ?? 28;
  const cellW = props.cellWidth ?? 80;
  const cellH = props.cellHeight ?? 80;
  const getItems = (): T[] =>
    typeof props.items === "function" ? (props.items as () => T[])() : props.items;

  // Scroll + viewport are host-realm signals; the accessor child reads them so a
  // change re-windows just this binding (the renderer's reactive insert slot).
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportH, setViewportH] = createSignal(0);
  const [containerW, setContainerW] = createSignal(0);

  const content = (): WidgetTree => {
    const items = getItems();
    if (layout === "grid") {
      const w = computeGridWindow({
        scrollTop: scrollTop(),
        viewportHeight: viewportH(),
        cellWidth: cellW,
        cellHeight: cellH,
        containerWidth: containerW(),
        count: items.length,
        overscan: props.overscan,
      });
      const cells: WidgetTree[] = [];
      for (let i = w.startIndex; i < w.endIndex; i++) {
        const row = Math.floor(i / w.columns);
        const col = i % w.columns;
        cells.push(
          Box({
            style: {
              position: "absolute",
              top: `${row * cellH}px`,
              left: `${col * cellW}px`,
              width: `${cellW}px`,
              height: `${cellH}px`,
            },
            children: props.renderItem(items[i], i),
          }),
        );
      }
      return Box({ style: { position: "relative", height: `${w.totalHeight}px` }, children: cells });
    }
    const w = computeListWindow({
      scrollTop: scrollTop(),
      viewportHeight: viewportH(),
      itemHeight,
      count: items.length,
      overscan: props.overscan,
    });
    const rows: WidgetTree[] = [];
    for (let i = w.startIndex; i < w.endIndex; i++) {
      rows.push(
        Box({
          style: {
            position: "absolute",
            top: `${i * itemHeight}px`,
            left: "0",
            right: "0",
            height: `${itemHeight}px`,
            boxSizing: "border-box",
            display: "flex",
            alignItems: "center",
            ...listRowStyle(i),
          },
          children: props.renderItem(items[i], i),
        }),
      );
    }
    return Box({ style: { position: "relative", height: `${w.totalHeight}px` }, children: rows });
  };

  const container = Box({
    scrollbar: "default",
    style: { overflow: "auto", position: "relative", ...(props.style ?? {}) },
    children: content,
  });

  // Host wiring: track scrollTop + measure the viewport. clientHeight is 0 until
  // the node is attached + laid out, so a ResizeObserver supplies the real size
  // post-attach (which re-windows via the signal).
  setMountHook(container, (el: HTMLElement) => {
    const measure = (): void => {
      setViewportH(el.clientHeight);
      setContainerW(el.clientWidth);
    };
    measure();
    el.addEventListener("scroll", () => setScrollTop(el.scrollTop), { passive: true });
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
    }
  });
  return container;
}
