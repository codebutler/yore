// FolderView probe (NOT a shipping app) — see scripts/visual/folder-view-e2e.mjs.
// Lists /Home in the reactive icon grid: dblclick a folder navigates (path
// signal → FolderView re-lists + re-subscribes), "Up" walks back, selection is
// reported. Proves reactive navigation + vfs.subscribe live updates + selection.
import { Window, Box, Text, Button, FolderView, createSignal } from "pc-ui";
import type { FolderEntry } from "pc-ui";

export function App() {
  const [path, setPath] = createSignal("/Home");

  const goUp = (): void => {
    const p = path() as string;
    const i = p.lastIndexOf("/");
    if (i > 0) setPath(p.slice(0, i));
  };

  return (
    <Window title="Folder Probe" width={440} height={360}>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box
          style={{
            display: "flex",
            gap: "6px",
            padding: "6px",
            alignItems: "center",
            flex: "0 0 auto",
          }}
        >
          <Button variant="default" size="sm" onClick={goUp}>
            Up
          </Button>
          <Text style={{ fontFamily: "'VT323', monospace", fontSize: "14px" }}>
            {() => path()}
          </Text>
        </Box>
        <FolderView
          path={() => path() as string}
          multi
          onOpen={(entry: FolderEntry) => {
            if (entry.type === "folder") setPath(entry.path);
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
