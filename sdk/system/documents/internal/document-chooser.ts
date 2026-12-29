// How a document app's Open… and New… choose a document, on any host.
//
// The host's file panels decide it (`FilePanelHost.embeddable`, a declared
// capability, not a probe):
// - On YoreOS the panels are the Yore picker, whose browse view is a widget,
//   so the document dialog holds it as its Existing tab.
// - The Mac's panels (NSOpenPanel) only stand alone. So Open… is that panel,
//   filtered to what the app opens; New… makes the app's one new document;
//   and the dialog (without Existing; its Open… button opens the panel)
//   shows only for what a panel cannot offer, several templates or the app's
//   own sources (`standaloneRoute`).
// documents.ts's chooseDocument acts on the choice.

import type { Window } from "../../../gui/toolkit.ts";
import type { FilePanelHost } from "../../../platform/file-panels.ts";
import { panelRequest } from "../../dialog/internal/file-picker.ts";
import { userPicked } from "../../files/internal/files-binding.ts";
import type { DocumentCfg } from "../model.ts";
import {
  existingStartFolder,
  newTemplates,
  recentRows,
  standaloneRoute,
} from "./document-dialog-model.ts";
import type { DocumentChoice, DocumentDialogRequest } from "./document-dialog.ts";

export interface DocumentChooserRequest {
  /** The window it belongs to, as a sheet; none: free-standing. */
  readonly parent: Window | null;
  readonly signal?: AbortSignal;
  readonly tab: "new" | "open";
  /** The app's recents that still exist, newest first. */
  readonly recents: readonly string[];
}

export interface DocumentChooserHost {
  /** The bound file panels. */
  readonly panels: FilePanelHost;
  /** Shows the document dialog (document-dialog.ts). */
  showDialog(
    cfg: DocumentCfg,
    request: DocumentDialogRequest,
  ): Promise<DocumentChoice | "help" | "browse" | null>;
  /** Where Open starts with no recents (the Documents folder). */
  readonly documentsFolder: string;
}

/** What the user chose: a template, a file, "help", or null (cancelled). */
export async function chooseDocumentFrom(
  host: DocumentChooserHost,
  cfg: DocumentCfg,
  request: DocumentChooserRequest,
): Promise<DocumentChoice | "help" | null> {
  const dialog = () =>
    host.showDialog(cfg, {
      parent: request.parent,
      ...(request.signal ? { signal: request.signal } : {}),
      tab: request.tab,
      recents: request.recents,
      existing: host.panels.embeddable ? "tab" : "button",
    });
  if (host.panels.embeddable) {
    const choice = await dialog();
    // An embedded dialog has its Existing tab, never an Open… button.
    return choice === "browse" ? null : choice;
  }
  const route = standaloneRoute(cfg, request.tab);
  if (route === "new") {
    const template = newTemplates(cfg)[0];
    return template ? { kind: "template", template } : null;
  }
  if (route === "dialog") {
    const choice = await dialog();
    if (choice !== "browse") return choice;
  }
  return openPanel(host, cfg, request);
}

/** The host's Open panel, for one file of the kinds the app opens. */
async function openPanel(
  host: DocumentChooserHost,
  cfg: DocumentCfg,
  request: DocumentChooserRequest,
): Promise<DocumentChoice | null> {
  const picked = await userPicked(() =>
    host.panels.pick(
      panelRequest({
        title: "Open",
        mode: "file",
        okLabel: "Open",
        startPath: existingStartFolder(
          recentRows(request.recents),
          cfg.startFolder ?? host.documentsFolder,
        ),
        ...(cfg.fileAccept ? { fileAccept: cfg.fileAccept } : {}),
        parent: request.parent,
      }),
      request.signal,
    ),
  );
  const path = picked?.[0];
  return path ? { kind: "file", path } : null;
}
