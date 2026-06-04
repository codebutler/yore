// FolderView + PathBar probe (NOT a shipping app) — a mini-Filer used by
// scripts/visual/folder-view-e2e.mjs + scripts/visual/path-bar-e2e.mjs.
// Owns a path-history stack (so Back/Forward/Up are exercised); FolderView lists
// the current path, PathBar drives navigation. Proves reactive navigation,
// vfs.subscribe live updates, selection, and the path-bar crumbs/type-a-path.
import { Window, Box, FolderView, PathBar } from "pc-ui";
import { createSignal, createEffect, onCleanup } from "solid";
import type { FolderEntry } from "pc-ui";
import { list, subscribe, glyphForEntry, stat } from "pc-os/vfs";

export function App() {
  // History stack + cursor — the host owns history; PathBar just reports intent.
  // createSignal infers Signal<string[]> and Signal<number> from the initializers.
  const [hist, setHist] = createSignal(["/Home"]);
  const [idx, setIdx] = createSignal(0);
  const path = (): string => hist()[idx()];

  // Own the directory data + selection (the inert FolderView renders them as
  // controlled props) — the compartment-owns-VFS pattern via pc-os/vfs.
  const [fentries, setFentries] = createSignal<FolderEntry[]>([]);
  const [selSet, setSelSet] = createSignal<Set<string>>(new Set());
  let reqId = 0;
  const refetch = async (p: string): Promise<void> => {
    const my = ++reqId;
    let next: FolderEntry[];
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions
      next = (await list(p)) as FolderEntry[];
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
    setSelSet(new Set());
    void refetch(p);
    const unsub = subscribe(p, () => void refetch(p));
    onCleanup(() => unsub());
  });

  const goTo = (p: string): void => {
    if (p === path()) return;
    const h = hist().slice(0, idx() + 1);
    h.push(p);
    setHist(h);
    setIdx(h.length - 1);
  };
  const goBack = (): void => {
    if (idx() > 0) setIdx(idx() - 1);
  };
  const goForward = (): void => {
    if (idx() < hist().length - 1) setIdx(idx() + 1);
  };
  const goUp = (): void => {
    const p = path();
    const i = p.lastIndexOf("/");
    if (i > 0) goTo(p.slice(0, i));
  };

  return (
    <Window title="Folder Probe" width={460} height={360}>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={{ display: "flex", padding: "6px", flex: "0 0 auto" }}>
          <PathBar
            path={() => path()}
            onNavigate={goTo}
            goBack={goBack}
            goForward={goForward}
            goUp={goUp}
            canGoBack={() => idx() > 0}
            canGoForward={() => idx() < hist().length - 1}
            canGoUp={() => path() !== "/"}
            validateFolder={async (p: string): Promise<boolean> => {
              try {
                // oxlint-disable-next-line typescript/consistent-type-assertions
                const s = (await stat(p)) as { type?: string } | null;
                return !!s && s.type === "folder";
              } catch {
                return false;
              }
            }}
          />
        </Box>
        <FolderView
          entries={() => fentries()}
          selected={() => selSet()}
          multi
          onOpen={(entry: FolderEntry) => {
            if (entry.type === "folder") goTo(entry.path);
          }}
          onSelectionChange={(paths: Set<string>) => {
            setSelSet(paths);
            console.log("[folder-probe] selected", [...paths]);
          }}
          onContextMenu={(entry: FolderEntry | null, x: number, y: number) =>
            console.log("[folder-probe] ctx", entry ? entry.path : "(folder bg)", x, y)
          }
        />
      </Box>
    </Window>
  );
}
