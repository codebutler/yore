// What a kind gives a window that shows one of its files (KindDeps.install
// on the desktop): the document chrome's configuration and the file, which
// the window's mount installs the chrome with (semantic-window-mounts.ts),
// and the document's own history and revert (none for a viewed file: its
// window offers no Undo, History or Revert to).

import type { Window } from "../../../gui/internal/widgets/window.ts";
import type { DocumentCfg } from "../../../system/documents/model.ts";
import { setDocumentHistory, setDocumentRevert } from "../../../system/documents.ts";
import { setDocumentWindowConfig } from "../../../system/documents/internal/document-window-config.ts";
import type { DocumentHistory, DocumentRevert } from "./value-document.ts";

export function installKindWindow(
  win: Window,
  doc: {
    cfg: DocumentCfg;
    inode: string;
    history: DocumentHistory | null;
    revert: DocumentRevert | null;
  },
): void {
  setDocumentWindowConfig(win, { cfg: doc.cfg, file: doc.inode });
  if (doc.history) setDocumentHistory(win, doc.history);
  if (doc.revert) setDocumentRevert(win, doc.revert);
}
