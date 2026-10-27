// WASM-4 file-picker and VFS coordination. The app view owns the launcher;
// the retained console runs cartridge bytes.

import { readBlob, stat } from "../../sdk/system/files.ts";
import type { Wasm4View } from "./view.ts";
import { openFileDialog } from "../../sdk/system/dialog.ts";

interface CartEntry {
  readonly path: string;
  readonly origName?: string;
  readonly name?: string;
}

export interface Wasm4Driver {
  openFile(entry: unknown): Promise<void>;
}

export function createWasm4Driver(view: Wasm4View): Wasm4Driver {
  async function openFile(entryValue: unknown): Promise<void> {
    const entry = entryValue as CartEntry | null;
    if (!entry?.path) return;
    try {
      const blob = await readBlob(entry.path);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const name = (entry.origName ?? entry.name ?? "cart").replace(/\.wasm$/i, "");
      view.console.openCart(bytes, `wasm4-${name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[wasm4] VFS cart load failed", error);
      view.showError(message);
    }
  }

  view.commands.open.onRun(() => {
    void (async () => {
      const entry = await openFileDialog({ title: "Open WASM-4 Cart", folder: "/" });
      if (entry) await openFile(await stat(entry));
    })();
  });

  return { openFile };
}
