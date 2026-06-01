// FolderView + PathBar probe (NOT a shipping app) — a mini-Filer used by
// scripts/visual/folder-view-e2e.mjs + scripts/visual/path-bar-e2e.mjs.
// Owns a path-history stack (so Back/Forward/Up are exercised); FolderView lists
// the current path, PathBar drives navigation. Proves reactive navigation,
// vfs.subscribe live updates, selection, and the path-bar crumbs/type-a-path.
import { Window, Box, FolderView, PathBar, createSignal } from "pc-ui";
import type { FolderEntry } from "pc-ui";

export function App() {
  // History stack + cursor — the host owns history; PathBar just reports intent.
  const [hist, setHist] = createSignal(["/Home"]);
  const [idx, setIdx] = createSignal(0);
  const path = (): string => (hist() as string[])[idx() as number];

  const goTo = (p: string): void => {
    if (p === path()) return;
    const h = (hist() as string[]).slice(0, (idx() as number) + 1);
    h.push(p);
    setHist(h);
    setIdx(h.length - 1);
  };
  const goBack = (): void => {
    if ((idx() as number) > 0) setIdx((idx() as number) - 1);
  };
  const goForward = (): void => {
    if ((idx() as number) < (hist() as string[]).length - 1) setIdx((idx() as number) + 1);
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
            canGoBack={() => (idx() as number) > 0}
            canGoForward={() => (idx() as number) < (hist() as string[]).length - 1}
            canGoUp={() => path() !== "/"}
          />
        </Box>
        <FolderView
          path={() => path()}
          multi
          onOpen={(entry: FolderEntry) => {
            if (entry.type === "folder") goTo(entry.path);
          }}
          onSelectionChange={(paths: Set<string>) =>
            console.log("[folder-probe] selected", [...paths])
          }
          onContextMenu={(entry: FolderEntry | null, x: number, y: number) =>
            console.log("[folder-probe] ctx", entry ? entry.path : "(folder bg)", x, y)
          }
        />
      </Box>
    </Window>
  );
}
