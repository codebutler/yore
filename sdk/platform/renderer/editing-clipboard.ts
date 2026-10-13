import type { EditingClipboardRequest, EditingInput } from "./editing-contract.ts";

/** A host's synchronous clipboard, as an editor projection sees it. */
export interface EditingClipboardPort {
  /** The clipboard's text, or null when the host cannot read it now. */
  read(): string | null;
  /** Whether the host took the text. */
  write(text: string): boolean;
}

/** Carries out a clipboard chord the editing session recognized
 *  (`EditingPresentation.clipboard`): copy and cut write the selected text
 *  the session sent, and a cut then removes it, only once the host took it;
 *  paste inserts what the host reads (the session makes it one "Paste" step). The policy — which
 *  chord, what a read-only field allows, what is copied — is the session's;
 *  this is only the I/O every projection with a direct clipboard shares. */
export function fulfilEditingClipboard(
  request: EditingClipboardRequest,
  clipboard: EditingClipboardPort,
  apply: (input: EditingInput) => unknown,
): void {
  if (request.action === "paste") {
    const text = clipboard.read();
    if (text !== null) apply({ type: "text", text, source: "paste" });
    return;
  }
  if (clipboard.write(request.text) && request.action === "cut") apply({ type: "cut" });
}
