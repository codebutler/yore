// pc-os/files — the file picker exposed to app compartments via the SES module
// map (the v2 surface for v1's js/file-picker.js pickPath). It composes the
// existing pieces: a modal dialog (pc-os/dialog) hosting a PathBar + FolderView,
// resolving to the chosen path (or null on cancel). Host-instantiated (the
// dialog + widgets are host-realm); apps `require("pc-os/files")` and await the
// promise across the membrane — only a string|null crosses back.
//
//   const path = await pickPath({ title: "Open", start: "/Home/Documents" });
//   if (path == null) return; // cancelled
//
// SCOPE (this slice): OPEN mode — pick an existing file or folder (dblclick a
// folder descends; select + Open resolves it). DEFERRED: save mode (a filename
// field + folder pick), selectableTypes filtering, multi-select. Faithful to v1
// pickPath's open flow + the file-picker chrome (PathBar + bordered folder view).
import { createSignal, createEffect, onCleanup } from "solid";
import { Box, PathBar, FolderView } from "/js/ui/index.ts";
import type { FolderEntry } from "/js/ui/index.ts";
import { customDialog } from "/js/runtime/capabilities/dialog.ts";
import { dirname } from "/js/runtime/capabilities/documents-util.ts";
// Host realm: the picker OWNS the VFS listing + glyph resolution (the inert
// FolderView renders entries/selected as data) — the same lift Filer does.
import { list as vfsList, subscribe as vfsSubscribe, stat as vfsStat } from "/legacy/vfs/index.js";
import { glyphForEntry } from "/legacy/icon-glyph.js";

export interface PickPathOpts {
  title?: string;
  // Folder to open the picker in (default /Home).
  start?: string;
  okLabel?: string;
}

export function pickPath(opts: PickPathOpts = {}): Promise<string | null> {
  const [path, setPath] = createSignal(opts.start ?? "/Home");
  // The picker OWNS the directory data + selection (the inert FolderView renders
  // them as controlled props). Entries are glyph-enriched so the view draws the
  // glyph as data.
  const [fentries, setFentries] = createSignal<FolderEntry[]>([]);
  const [selSet, setSelSet] = createSignal<Set<string>>(new Set());
  // Captured selection — OK reads the latest single pick. (customDialog resolves
  // a bool; we map true → the picked path.)
  let selected: string | null = null;

  const goTo = (p: string): void => { setPath(p); };
  const goUp = (): void => {
    const p = path();
    if (p !== "/") goTo(dirname(p));
  };

  // Re-list + re-subscribe on path change; glyph-enrich; clear selection.
  let reqId = 0;
  const refetch = async (p: string): Promise<void> => {
    const my = ++reqId;
    let next: FolderEntry[];
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions
      next = (await vfsList(p)) as FolderEntry[];
    } catch {
      if (my !== reqId) return;
      setFentries([]);
      return;
    }
    if (my !== reqId) return;
    // oxlint-disable-next-line typescript/consistent-type-assertions
    setFentries(next.map((e) => ({ ...e, glyph: glyphForEntry(e) as FolderEntry["glyph"] })));
  };
  createEffect(() => {
    const p = path();
    selected = null;
    setSelSet(new Set());
    void refetch(p);
    const unsub = vfsSubscribe(p, () => void refetch(p));
    onCleanup(() => unsub());
  });

  const body = Box({
    style: { display: "flex", flexDirection: "column", height: "100%", gap: "6px" },
    children: [
      Box({
        style: { display: "flex", padding: "2px 0", flex: "0 0 auto" },
        children: PathBar({
          path,
          onNavigate: goTo,
          goUp,
          canGoUp: () => path() !== "/",
          validateFolder: async (p: string): Promise<boolean> => {
            try {
              // oxlint-disable-next-line typescript/consistent-type-assertions
              const s = (await vfsStat(p)) as { type?: string } | null;
              return !!s && s.type === "folder";
            } catch {
              return false;
            }
          },
        }),
      }),
      FolderView({
        entries: () => fentries(),
        selected: () => selSet(),
        style: { flex: "1 1 auto", minHeight: 0, border: "1px solid rgb(var(--c-accent) / 0.35)" },
        onSelectionChange: (paths: Set<string>) => {
          setSelSet(paths);
          // Iterate to extract the first element — avoids array-index T|undefined widening.
          selected = null;
          for (const p of paths) { selected = p; break; }
        },
        onOpen: (entry: FolderEntry) => {
          if (entry.type === "folder") goTo(entry.path);
          else selected = entry.path;
        },
      }),
    ],
  });

  return customDialog({
    title: opts.title ?? "Open",
    body,
    okLabel: opts.okLabel ?? "Open",
    width: 600,
    height: 460,
  }).then((ok) => (ok ? selected : null));
}
