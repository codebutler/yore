// What a kind gives a window that shows one of its files (KindDeps.install
// on the desktop): the document chrome's configuration and the file, which
// the window's mount installs the chrome with (semantic-window-mounts.ts),
// and the document's own history and revert.

import type { Window } from "../../../gui/internal/widgets/window.ts";
import type { DocumentCfg } from "../../../system/documents/model.ts";
import { setDocumentHistory, setDocumentRevert } from "../../../system/documents.ts";
import { setDocumentWindowConfig } from "../../../system/documents/internal/document-window-config.ts";
import type { DocumentHistory, DocumentRevert } from "./value-document.ts";

export function installKindWindow(
  win: Window,
  doc: { cfg: DocumentCfg; inode: string; history: DocumentHistory; revert: DocumentRevert },
): void {
  setDocumentWindowConfig(win, { cfg: doc.cfg, file: doc.inode });
  setDocumentHistory(win, doc.history);
  setDocumentRevert(win, doc.revert);
}
