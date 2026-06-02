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
import { createSignal } from "/vendor/solid/solid.mjs";
import { Box, PathBar, FolderView } from "/js/lib/pc-ui/index.ts";
import type { FolderEntry } from "/js/lib/pc-ui/index.ts";
import { customDialog } from "/js/lib/pc-os/dialog.ts";

export interface PickPathOpts {
  title?: string;
  // Folder to open the picker in (default /Home).
  start?: string;
  okLabel?: string;
}

function parentOf(p: string): string {
  if (!p || p === "/") return "/";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

export function pickPath(opts: PickPathOpts = {}): Promise<string | null> {
  const [path, setPath] = createSignal(opts.start ?? "/Home");
  // Captured selection — FolderView reports it via onSelectionChange; OK reads
  // the latest. (customDialog resolves a bool; we map true → the picked path.)
  let selected: string | null = null;

  const goTo = (p: string): void => { setPath(p); };
  const goUp = (): void => {
    const p = path();
    if (p !== "/") goTo(parentOf(p));
  };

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
        }),
      }),
      FolderView({
        path,
        style: { flex: "1 1 auto", minHeight: 0, border: "1px solid rgb(var(--c-accent) / 0.35)" },
        onSelectionChange: (paths: Set<string>) => {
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
