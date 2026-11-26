// WASM-4 file-picker and VFS coordination. The app view owns the launcher;
// the retained console runs cartridge bytes.

import { readBlob, stat, folder } from "../../sdk/system/files.ts";
import type { Wasm4View } from "./view.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  chooseDocument,
  noteDocumentRecent,
  type DocumentCfg,
} from "../../sdk/system/documents.ts";

interface CartEntry {
  readonly path: string;
  readonly origName?: string;
  readonly name?: string;
}

export interface Wasm4Driver {
  openFile(entry: unknown): Promise<void>;
}

export function createWasm4Driver(view: Wasm4View, window: Window): Wasm4Driver {
  // Open from Files is the desktop's document dialog: carts only, with the
  // carts opened lately on its Recent tab.
  const carts: DocumentCfg = {
    app: "wasm4",
    appLabel: "WASM-4",
    fileIcon: "px-wasm4",
    canCreate: false,
    fileAccept: ".wasm",
    get startFolder() {
      return folder("home");
    },
    open: async (path) => openFile(await stat(path)),
  };

  async function openFile(entryValue: unknown): Promise<void> {
    const entry = entryValue as CartEntry | null;
    if (!entry?.path) return;
    try {
      const blob = await readBlob(entry.path);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const name = (entry.origName ?? entry.name ?? "cart").replace(/\.wasm$/i, "");
      view.console.openCart(bytes, `wasm4-${name}`);
      noteDocumentRecent(carts, entry.path);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[wasm4] VFS cart load failed", error);
      view.showError(message);
    }
  }

  view.commands.open.onRun(() => void chooseDocument(carts, { parent: window }));

  return { openFile };
}
