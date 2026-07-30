// mail-window.ts — Mail's small DOM driver. The toolkit views (view.ts /
// compose-view.ts) own all the chrome; this file owns the two irreducibly-DOM
// bits: the preview BODY host (plain text, or a custom-kind renderer such as a
// calendar invite that owns its own DOM) and the two rich dialogs (paste-pubkey
// with an optional Address-Book save, and the "save sender as a card" prompt)
// that need more than a single text field. DOM-typed driver: checked with the
// real `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it
// from the no-DOM gate), zero `any`. index.ts stays DOM-free by calling these
// seams; the `.hostEl()` element arrives as `unknown` and is cast once.

import { getPreviewRenderer } from "../../mail/preview-renderers.ts";
import { customDialog } from "../../dialog.ts";
import { Box, Input, Checkbox } from "../../../sdk/gui/toolkit.ts";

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
// plain text body. Mirrors the classic mail preview body path.
export function createMailPreview(hostEl: unknown): MailPreview {
  const host = hostEl as HTMLElement;
  host.style.whiteSpace = "pre-wrap";
  host.style.wordBreak = "break-word";
  return {
    setBody(env: unknown) {
      const e = env as EnvelopeSlice | null | undefined;
      host.replaceChildren();
      const renderer = e?.kind ? getPreviewRenderer(e.kind) : null;
      if (renderer) {
        try {
          renderer(env, host);
        } catch (err) {
          console.error("[mail] preview renderer threw:", err);
          host.textContent = e?.body || "";
        }
      } else {
        host.textContent = e?.body || "";
      }
    },
    clear() {
      host.replaceChildren();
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
  const input = inputWidget.el as HTMLInputElement;
  input.spellcheck = false;
  body.child(inputWidget);
  body.child(
    new Box()
      .mT(6)
      .size(12)
      .opacity(0.7)
      .text("Ask the recipient to copy their Mail address from the Mail toolbar."),
  );

  const saveRow = new Box().mT(8).flexRow().items("center").gap(4);
  const cbWidget = new Checkbox();
  const cb = cbWidget.el as HTMLInputElement;
  yore.id = "mail-compose-paste-save";
  const cbLabel = document.createElement("label");
  cbLabel.htmlFor = yore.id;
  cbLabel.textContent = " Save to Address Book as: ";
  const nameInputWidget = new Input({ bare: true });
  nameInputWidget.placeholder("Name");
  const nameInput = nameInputWidget.el as HTMLInputElement;
  nameInput.spellcheck = false;
  saveRow.child(cbWidget);
  saveRow.el.appendChild(cbLabel);
  saveRow.child(nameInputWidget);
  body.child(saveRow);

  setTimeout(() => input.focus(), 0);
  const ok = await customDialog({
    title: "Add recipient by pubkey",
    body,
    okLabel: "Add",
    cancelLabel: "Cancel",
  });
  if (!ok) return null;
  const hex = String(input.value || "")
    .trim()
    .toLowerCase();
  const saveName = yore.checked ? String(nameInput.value || "").trim() : "";
  return { hex, saveName };
}

// The "Save this sender to the Address Book?" dialog (clicking a preview's From
// link for an unknown pubkey). Resolves the entered name or null on cancel.
export async function newCardDialog(prompt: string, defaultName: string): Promise<string | null> {
  const body = new Box();
  body.child(new Box().text(prompt));
  const nameRow = new Box().mT(8);
  nameRow.el.appendChild(document.createTextNode("Name: "));
  const nameInputWidget = new Input({ bare: true });
  nameInputWidget.value(defaultName || "");
  const nameInput = nameInputWidget.el as HTMLInputElement;
  nameInput.spellcheck = false;
  nameRow.child(nameInputWidget);
  body.child(nameRow);
  setTimeout(() => nameInput.focus(), 0);
  const ok = await customDialog({
    title: "New card",
    body,
    okLabel: "Open Card",
    cancelLabel: "Cancel",
  });
  if (!ok) return null;
  return String(nameInput.value || "").trim();
}

// pagehide flush residue (the one genuine `window` global), parked here.
export function bindMailPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}
