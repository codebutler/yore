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
function listRowStyle(index: number, selected: boolean): StyleObject {
  // A selected row gets v1's full-row accent wash (cb-table.css:
  // `tbody tr.is-selected { background: rgb(var(--c-accent) / 0.22); }`),
  // overriding the odd-stripe; unselected rows keep the odd/even stripe. The
  // hover fill (0.1) sits below the selected wash, so selected rows stay solid.
  return {
    borderBottom: "1px solid rgb(var(--c-accent) / 0.12)",
    ...(selected
      ? { background: "rgb(var(--c-accent) / 0.22)" }
      : index % 2 === 0
        ? { background: "rgb(var(--c-accent) / 0.04)" }
        : {}),
    "&:hover": {
      ...(selected ? {} : { background: "rgb(var(--c-accent) / 0.1)" }),
      cursor: "var(--cursor-pointer)",
    },
  };
}

// Grid-mode scroller chrome — replicates v1's `.cb-folder-view-grid`
// (css/cb-folder-view.css:55-66): 10px padding, 8px gap between tiles, and the
// faint 10px graph-paper background (two 1px accent-tinted gradients at 0.02).
// FolderView uses a native CSS grid for the same effect; ListView is virtualized
// (absolute-positioned cells), so the padding offsets every cell and the gap is
// folded into the cell pitch (see the grid branch below). Token-only colors that
// flip with the theme.
const GRID_PADDING = 10;
const GRID_GAP = 8;
const GRID_BACKGROUND: StyleObject = {
  backgroundImage:
    "linear-gradient(to right, rgb(var(--c-accent) / 0.02) 1px, transparent 1px), " +
    "linear-gradient(to bottom, rgb(var(--c-accent) / 0.02) 1px, transparent 1px)",
  backgroundSize: "10px 10px",
};

export interface ListViewProps<T> {
  items: T[] | (() => T[]);
  layout?: "list" | "grid";
  // list: row height (px). grid: cell box.
  itemHeight?: number;
  cellWidth?: number;
  cellHeight?: number;
  renderItem: (item: T, index: number) => WidgetTree;
  // list only — when an item is selected the ROW gets v1's full-row accent wash
  // (cb-table `tbody tr.is-selected`, 0.22), matching how v1 list mode paints
  // selection on the <tr> rather than the cell. Omit and rows stripe normally.
  isSelected?: (item: T, index: number) => boolean;
  overscan?: number;
  // grid only — inter-cell gap + container padding (default v1's 8px / 10px,
  // from .cb-folder-view-grid). The graph-paper background is on by default in
  // grid mode (set `false` to suppress for non-folder grids).
  gap?: number;
  padding?: number;
  gridBackground?: boolean;
  style?: StyleObject;
}

export function ListView<T>(props: ListViewProps<T>): ElementSpec {
  const layout = props.layout ?? "list";
  const itemHeight = props.itemHeight ?? 28;
  const cellW = props.cellWidth ?? 80;
  const cellH = props.cellHeight ?? 80;
  const gap = props.gap ?? GRID_GAP;
  const pad = props.padding ?? GRID_PADDING;
  const gridBg = props.gridBackground ?? true;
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
      // Fold the inter-cell gap into the windowing PITCH (cell box + gap), so
      // column count + total height stay consistent with the gapped layout. The
      // cell BOX renders at cellW×cellH; cells advance by the pitch. The 10px
      // container padding (subtracted from the measured width before column
      // math, then re-added as an origin offset) reproduces v1's
      // `.cb-folder-view-grid` { padding: 10px; gap: 8px; }.
      const pitchW = cellW + gap;
      const pitchH = cellH + gap;
      const innerW = Math.max(0, containerW() - pad * 2);
      const w = computeGridWindow({
        scrollTop: Math.max(0, scrollTop() - pad),
        viewportHeight: viewportH(),
        cellWidth: pitchW,
        cellHeight: pitchH,
        containerWidth: innerW,
        count: items.length,
        overscan: props.overscan,
      });
      const cells: WidgetTree[] = [];
      for (let i = w.startIndex; i < w.endIndex; i++) {
        const row = Math.floor(i / w.columns);
        const col = i % w.columns;
        cells.push(
          <Box
            style={{
              position: "absolute",
              top: `${pad + row * pitchH}px`,
              left: `${pad + col * pitchW}px`,
              width: `${cellW}px`,
              height: `${cellH}px`,
            }}
          >
            {props.renderItem(items[i], i)}
          </Box>,
        );
      }
      // totalHeight (rows × pitch) trims the trailing gap and re-adds the top +
      // bottom padding for an accurate scroll spacer.
      const spacerH = w.totalHeight > 0 ? w.totalHeight - gap + pad * 2 : 0;
      return <Box style={{ position: "relative", height: `${spacerH}px` }}>{cells}</Box>;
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
      const sel = props.isSelected ? props.isSelected(items[i], i) : false;
      rows.push(
        <Box
          style={{
            position: "absolute",
            top: `${i * itemHeight}px`,
            left: "0",
            right: "0",
            height: `${itemHeight}px`,
            boxSizing: "border-box",
            display: "flex",
            alignItems: "center",
            ...listRowStyle(i, sel),
          }}
        >
          {props.renderItem(items[i], i)}
        </Box>,
      );
    }
    return <Box style={{ position: "relative", height: `${w.totalHeight}px` }}>{rows}</Box>;
  };

  const container = (
    <Box
      scrollbar="default"
      style={{
        overflow: "auto",
        position: "relative",
        // Grid mode paints v1's faint 10px graph-paper background on the scroller
        // (FolderView puts it on its native grid; here it rides the container so it
        // tiles under the absolute-positioned cells). props.style wins last.
        ...(layout === "grid" && gridBg ? GRID_BACKGROUND : {}),
        ...(props.style ?? {}),
      }}
    >
      {content}
    </Box>
  ) as ElementSpec;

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
