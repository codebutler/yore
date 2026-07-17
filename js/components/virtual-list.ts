// Thin vanilla wrapper around @tanstack/virtual-core: renders only the
// visible window of a (potentially huge) flat list into a scroll container,
// so a 38k-row list stays a few dozen DOM nodes. The caller supplies a
// `renderRow(item, index) → HTMLElement`; we position rows absolutely inside
// a spacer sized to the full list.
//
// Usage:
//   const vl = createVirtualList(scrollEl, { estimateSize: 28, renderRow });
//   vl.setItems(arr);          // swap the data (resets scroll to top)
//   vl.scrollToIndex(i);       // jump to a row
//   vl.destroy();              // tear down observers

import {
  Virtualizer,
  elementScroll,
  observeElementRect,
  observeElementOffset,
} from "../../vendor/tanstack-virtual/tanstack-virtual.mjs";

export function createVirtualList<T>(
  scrollEl: Element,
  {
    estimateSize = 28,
    overscan = 12,
    renderRow,
  }: {
    estimateSize?: number;
    overscan?: number;
    renderRow: (item: T, index: number) => HTMLElement | null | undefined;
  },
) {
  const spacer = document.createElement("div");
  spacer.style.position = "relative";
  spacer.style.width = "100%";
  scrollEl.appendChild(spacer);

  let items: T[] = [];
  let virt: Virtualizer | null = null;
  let cleanup: (() => void) | null = null;

  function paint() {
    if (!virt) return;
    spacer.style.height = virt.getTotalSize() + "px";
    spacer.textContent = "";
    for (const vi of virt.getVirtualItems()) {
      const row = renderRow(items[vi.index], vi.index);
      if (!row) continue;
      row.style.position = "absolute";
      row.style.top = "0";
      row.style.left = "0";
      row.style.right = "0";
      row.style.transform = `translateY(${vi.start}px)`;
      spacer.appendChild(row);
    }
  }

  function rebuild() {
    if (cleanup) cleanup();
    virt = new Virtualizer({
      count: items.length,
      getScrollElement: () => scrollEl,
      estimateSize: () => estimateSize,
      scrollToFn: elementScroll,
      observeElementRect,
      observeElementOffset,
      overscan,
      onChange: paint,
    });
    cleanup = virt._didMount();
    virt._willUpdate();
    paint();
  }

  return {
    setItems(next: T[]) {
      items = next ?? [];
      scrollEl.scrollTop = 0;
      rebuild();
    },
    scrollToIndex(i: number) {
      virt?.scrollToIndex(i, { align: "start" });
    },
    refresh() {
      paint();
    },
    count() {
      return items.length;
    },
    destroy() {
      if (cleanup) cleanup();
      spacer.remove();
    },
  };
}
