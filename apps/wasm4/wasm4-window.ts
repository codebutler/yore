// DOM-free WASM-4 application driver. The retained console owns the native
// launcher/player behind a closed renderer capability; this file owns only
// file-picker and VFS coordination.

import { readBlob } from "../../../sdk/system/files.ts";
import { pickPath } from "../../../sdk/system/dialog/internal/file-picker.ts";
import type { Wasm4Console } from "../../../sdk/gui/toolkit.ts";

interface CartEntry {
  readonly path: string;
  readonly origName?: string;
  readonly name?: string;
}

export interface Wasm4Driver {
  openFile(entry: unknown): Promise<void>;
}

export function createWasm4Driver(player: Wasm4Console): Wasm4Driver {
  async function openFile(entryValue: unknown): Promise<void> {
    const entry = entryValue as CartEntry | null;
    if (!entry?.path) return;
    try {
      const blob = await readBlob(entry.path);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const name = (entry.origName ?? entry.name ?? "cart").replace(/\.wasm$/i, "");
      player.openCart(bytes, `wasm4-${name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[wasm4] VFS cart load failed", error);
      player.showError(message);
    }
  }

  player.onOpenFileRequested(() => {
    void (async () => {
      const entry = await pickPath({ title: "Open WASM-4 Cart" });
      if (entry) await openFile(entry);
    })();
  });

  return { openFile };
}
