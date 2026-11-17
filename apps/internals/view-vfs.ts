// view-vfs.ts — the File System tab: origin storage usage
// (navigator.storage.estimate — the VFS lives in IndexedDB, so this is
// effectively its footprint) + the live VFS mount table (OS DataTable,
// classic persist key).

import {
  Box,
  StatusBar,
  DataTable,
  signal,
  computed,
  accentColor as accent,
  foregroundColor as fg,
  percent,
  Text,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import { vfsMountRows, vfsFooter } from "./catalog.ts";
import { formatBytes } from "./store.ts";
import { storageEstimate } from "./sys-driver.ts";

export function buildVfsTab(): Box {
  const usage = signal(0);
  const quota = signal(0);
  const usageError = signal<string | null>(null);
  const unavailable = signal(false);

  // .mon-vfs-bar / .mon-vfs-bar-fill
  const fill = new Box()
    .h(14)
    .background(accent(0.55))
    .motion(["width"], 400, "ease-out")
    .bindWidth(computed(() => percent(pct(usage.get(), quota.get()) * 100)));
  const bar = new Box()
    .h(14)
    .boxBorder()
    .border(accent(0.4))
    .background(accent(0.06))
    .clip()
    .child(fill)
    .bindVisible(computed(() => !unavailable.get() && !usageError.get()));

  // .mon-perf-stats yore-selectable
  const stats = new Text()
    .selectable()
    .size(14)
    .tabularNums()
    .foreground(fg(0.9))
    .bindText(
      computed(() => {
        if (unavailable.get()) return "storage estimate unavailable in this browser";
        const err = usageError.get();
        if (err) return `storage estimate failed: ${err}`;
        const p = pct(usage.get(), quota.get());
        return `${formatBytes(usage.get())} / ${formatBytes(quota.get())} (${(p * 100).toFixed(2)}%)`;
      }),
    );

  // Panel with the .mon-vfs-storage overrides (flush border, header-strip
  // bottom divider, 8px/12px padding, 4px gap).
  const storagePanel = new Frame("Storage usage")
    .look("panel")
    .flexNone()
    .gap(4)
    .noBorder()
    .borderBottom(accent(0.3))
    .padY(8)
    .padX(12)
    .child(bar)
    .child(stats);

  const mounts = vfsMountRows();
  const table = new DataTable()
    .persist("internals.vfs")
    .columns([
      { id: "path", header: "Path", sortable: true, width: 280 },
      { id: "backend", header: "Backend", sortable: true, width: 140 },
      { id: "writable", header: "Writable", sortable: true, width: 120 },
    ])
    .data(mounts.map((r) => ({ id: r.path, cells: [r.path, r.backend, r.writable] })));

  const footer = new StatusBar().tabularNums().text(vfsFooter(mounts));

  const root = new Box().flexCol().fill().minH(0).child(storagePanel).child(table).child(footer);

  async function refreshStorage(): Promise<void> {
    const est = await storageEstimate();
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
  root.own(() => {
    clearInterval(tick);
  });

  return root;
}

function pct(used: number, quota: number): number {
  return quota ? used / quota : 0;
}
