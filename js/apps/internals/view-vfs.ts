// view-vfs.ts — the File System tab: origin storage usage
// (navigator.storage.estimate — the VFS lives in IndexedDB, so this is
// effectively its footprint) + the live VFS mount table (OS DataTable,
// classic persist key).

import {
  Box,
  Label,
  StatusBar,
  DataTable,
  signal,
  computed,
  accent,
  fg,
} from "../../../sdk/gui/toolkit.ts";
import { vfsMountRows, vfsFooter, type VfsMountRow } from "./catalog.ts";
import { formatBytes } from "./store.ts";
import { storageEstimate } from "./sys-host.js";

export function buildVfsTab(): Box {
  const usage = signal(0);
  const quota = signal(0);
  const usageError = signal<string | null>(null);
  const unavailable = signal(false);

  // .mon-vfs-bar / .mon-vfs-bar-fill
  const fill = new Box()
    .h(14)
    .bg(accent(0.55))
    .transition("width 0.4s ease-out")
    .bindStyle(
      "width",
      computed(() => `${(pct(usage.get(), quota.get()) * 100).toFixed(2)}%`),
    );
  const bar = new Box()
    .h(14)
    .boxBorder()
    .border(accent(0.4))
    .bg(accent(0.06))
    .clip()
    .child(fill)
    .bindVisible(computed(() => !unavailable.get() && !usageError.get()));

  // .mon-perf-stats cb-selectable
  const stats = new Label()
    .cls("cb-selectable")
    .size(14)
    .tabularNums()
    .color(fg(0.9))
    .bindText(
      computed(() => {
        if (unavailable.get()) return "storage estimate unavailable in this browser";
        const err = usageError.get();
        if (err) return `storage estimate failed: ${err}`;
        const p = pct(usage.get(), quota.get());
        return `${formatBytes(usage.get())} / ${formatBytes(quota.get())} (${(p * 100).toFixed(2)}%)`;
      }),
    );

  // .cb-panel with the .mon-vfs-storage overrides (flush border, header-strip
  // bottom divider, 8px/12px padding, 4px gap).
  const storagePanel = new Box()
    .cls("cb-panel")
    .flexNone()
    .gap(4)
    .borderNone()
    .borderBottom(accent(0.3))
    .padY(8)
    .padX(12)
    .child(new Label().cls("cb-panel-title").text("Storage usage"))
    .child(bar)
    .child(stats);

  const mounts = vfsMountRows();
  const table = new DataTable<VfsMountRow>()
    .persist("internals.vfs")
    .columns([
      { id: "path", header: "Path", accessor: (r) => r.path, sortable: true, width: 280 },
      { id: "backend", header: "Backend", accessor: (r) => r.backend, sortable: true, width: 140 },
      {
        id: "writable",
        header: "Writable",
        accessor: (r) => r.writable,
        sortable: true,
        width: 120,
      },
    ])
    .data(mounts);

  const footer = new StatusBar().tabularNums().text(vfsFooter(mounts));

  const root = new Box().flexCol().fill().minH(0).child(storagePanel).child(table).child(footer);

  async function refreshStorage(): Promise<void> {
    const est = (await storageEstimate()) as
      | { usage: number; quota: number }
      | { error: string }
      | null;
    if (!est) {
      unavailable.set(true);
      return;
    }
    if ("error" in est) {
      usageError.set(est.error);
      return;
    }
    usage.set(est.usage);
    quota.set(est.quota);
  }
  void refreshStorage();
  const tick = setInterval(() => void refreshStorage(), 5000);
  root.own(() => clearInterval(tick));

  return root;
}

function pct(used: number, quota: number): number {
  return quota ? used / quota : 0;
}
