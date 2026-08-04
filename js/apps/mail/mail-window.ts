// mail-window.ts — Mail's small DOM-touching seam, now DOM-free per
// #627/#807: the toolkit views (view.ts / compose-view.ts) own all the
// chrome; this file owns the two irreducibly-imperative bits — the preview
// BODY host (plain text, or a custom-kind renderer such as a calendar
// invite that owns its own DOM) and the two rich dialogs (paste-pubkey with
// an optional Address-Book save, and the "save sender as a card" prompt)
// that need more than a single text field. Every DOM touch now goes through
// sdk/platform's opaque-host seams (`styleHost`/`clearHostChildren`/
// `setHostText`/`mountHostChild`) or toolkit widgets — this file never
// names a DOM type, reads `.el`/`.raw`, or calls `wrapUnknown` itself.
// Checked with the no-DOM lib by tsconfig.nodom.json.

import { getPreviewRenderer } from "../../mail/preview-renderers.ts";
import { customDialog } from "../../dialog.ts";
import { Box, Input, Checkbox, Span } from "../../../sdk/gui/toolkit.ts";
import {
  createEl,
  mountHostChild,
  styleHost,
  clearHostChildren,
  setHostText,
} from "../../../sdk/platform/dom.ts";

// The slice of a mail envelope this driver reads (the full protocol shape
// lives in js/mail/protocol.js; payload typing is a separate burn-down).
interface EnvelopeSlice {
  kind?: string;
  body?: string;
}

export interface MailPreview {
  setBody(env: unknown): void;
  clear(): void;
}

// Fill the preview-body host with the message body — a registered custom-kind
// renderer if the envelope declares one (it owns the container's DOM), else the
// plain text body. Mirrors the classic mail preview body path. `getPreviewRenderer`
// already hands the renderer an opaque `unknown` host (js/mail/preview-renderers.ts
// is itself DOM-free by design), so this file passes `hostEl` straight through
// without ever unwrapping it.
export function createMailPreview(hostEl: unknown): MailPreview {
  styleHost(hostEl, "white-space", "pre-wrap");
  styleHost(hostEl, "word-break", "break-word");
  return {
    setBody(env: unknown) {
      const e = env as EnvelopeSlice | null | undefined;
      clearHostChildren(hostEl);
      const renderer = e?.kind ? getPreviewRenderer(e.kind) : null;
      if (renderer) {
        try {
          renderer(env, hostEl);
        } catch (err) {
          console.error("[mail] preview renderer threw:", err);
          setHostText(hostEl, e?.body || "");
        }
      } else {
        setHostText(hostEl, e?.body || "");
      }
    },
    clear() {
      clearHostChildren(hostEl);
    },
  };
}

// The "Add recipient by pubkey" dialog: a hex field + an optional
// "save to Address Book as <name>" row. Resolves the entered values or null.
export async function pubkeyDialog(): Promise<{ hex: string; saveName: string } | null> {
  // Toolkit widgets — the classic `.mail-compose-paste-input` class was
  // never actually styled by any stylesheet (dead CSS; inline cssText did
  // all the work), so the bare widget defaults reproduce exactly what
  // painted.
  const body = new Box();
  const inputWidget = new Input({ bare: true }).w("100%").boxBorder();
  inputWidget.placeholder("64 hex characters");
  inputWidget.attr("spellcheck", "false");
  body.child(inputWidget);
  body.child(
    new Box()
      .mT(6)
      .size(12)
      .opacity(0.7)
      .text("Ask the recipient to copy their Mail address from the Mail toolbar."),
  );

  const saveRow = new Box().mT(8).flexRow().items("center").gap(4);
  const cbWidget = new Checkbox().attr("id", "mail-compose-paste-save");
  const cbLabel = createEl("label");
  cbLabel.attr("for", "mail-compose-paste-save");
  cbLabel.text(" Save to Address Book as: ");
  const nameInputWidget = new Input({ bare: true });
  nameInputWidget.placeholder("Name");
  nameInputWidget.attr("spellcheck", "false");
  saveRow.child(cbWidget);
  saveRow.hostEl((rowEl) => mountHostChild(rowEl, cbLabel));
  saveRow.child(nameInputWidget);
  body.child(saveRow);

  setTimeout(() => inputWidget.focus(), 0);
  const ok = await customDialog({
    title: "Add recipient by pubkey",
    body,
    okLabel: "Add",
    cancelLabel: "Cancel",
  });
  if (!ok) return null;
  const hex = inputWidget.getValue().trim().toLowerCase();
  const saveName = cbWidget.isChecked() ? nameInputWidget.getValue().trim() : "";
  return { hex, saveName };
}

// The "Save this sender to the Address Book?" dialog (clicking a preview's From
// link for an unknown pubkey). Resolves the entered name or null on cancel.
export async function newCardDialog(prompt: string, defaultName: string): Promise<string | null> {
  const body = new Box();
  body.child(new Box().text(prompt));
  const nameRow = new Box().mT(8);
  nameRow.child(new Span("Name: "));
  const nameInputWidget = new Input({ bare: true });
  nameInputWidget.value(defaultName || "");
  nameInputWidget.attr("spellcheck", "false");
  nameRow.child(nameInputWidget);
  body.child(nameRow);
  setTimeout(() => nameInputWidget.focus(), 0);
  const ok = await customDialog({
    title: "New card",
    body,
    okLabel: "Open Card",
    cancelLabel: "Cancel",
  });
  if (!ok) return null;
  return nameInputWidget.getValue().trim();
}

// pagehide flush residue (the one genuine `window` global), routed through
// sdk/platform/dom.ts's `onPageHide` seam so this file never names
// `window` itself.
export { onPageHide as bindMailPageHide } from "../../../sdk/platform/dom.ts";
