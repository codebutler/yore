# Disk Usage

Disk Usage analyzes where your storage goes. It scans a folder tree and
shows every folder's cumulative size two ways: a sortable tree table on the
left and a sunburst chart on the right.

## Scanning

Pick a scan root in the toolbar — **Home Folder** (`/Home`, everything you
can write) or **Entire System** — and press the reload button (or
**Ctrl/⌘+R**) to rescan. The statusbar counts folders while a scan runs.

`/Neighbors` is never scanned: listing it would contact every online peer.

## The tree

Each row shows the folder's share of its parent (the percentage pill), its
cumulative size, how many items it contains, and when it was last modified.
Click the chevron (or double-click the row) to expand a folder. Clicking a
row selects it — the sunburst re-centers on the selected folder.

## The sunburst

The hub is the current folder; each ring outward is one level deeper, and a
segment's angle is proportional to its size. Hover a segment to read its
path and size in the statusbar. Click a segment to select and reveal it in
the tree; click the hub to step back up to the parent folder.
