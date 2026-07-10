// mail-window.ts — Mail's small DOM driver. The toolkit views (view.ts /
// compose-view.ts) own all the chrome; this file owns the two irreducibly-DOM
// bits: the preview BODY host (plain text, or a custom-kind renderer such as a
// calendar invite that owns its own DOM) and the two rich dialogs (paste-pubkey
// with an optional Address-Book save, and the "save sender as a card" prompt)
// that need more than a single text field. It's DOM-free-*typed* (in the no-DOM
// gate) the same way cam/stickies are — every DOM global comes off
// `const g: any = globalThis` and every element is `any`. index.ts stays
// DOM-free by calling these seams.

import { getPreviewRenderer } from "../../mail/preview-renderers.js";
import { customDialog } from "../../dialog.js";

const g: any = globalThis;

export interface MailPreview {
  setBody(env: any): void;
  clear(): void;
}

// Fill the preview-body host with the message body — a registered custom-kind
// renderer if the envelope declares one (it owns the container's DOM), else the
// plain text body. Mirrors the classic mail preview body path.
export function createMailPreview(hostEl: unknown): MailPreview {
  const host: any = hostEl;
  host.style.whiteSpace = "pre-wrap";
  host.style.wordBreak = "break-word";
  return {
    setBody(env: any) {
      host.replaceChildren();
      const renderer = env?.kind ? getPreviewRenderer(env.kind) : null;
      if (renderer) {
        try {
          renderer(env, host);
        } catch (e) {
          console.error("[mail] preview renderer threw:", e);
          host.textContent = env?.body || "";
        }
      } else {
        host.textContent = env?.body || "";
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
  const body = g.document.createElement("div");
  const input = g.document.createElement("input");
  input.type = "text";
  input.className = "mail-compose-paste-input";
  input.placeholder = "64 hex characters";
  input.spellcheck = false;
  input.style.cssText = "width:100%;box-sizing:border-box;";
  body.appendChild(input);
  const help = g.document.createElement("div");
  help.textContent = "Ask the recipient to copy their Mail address from the Mail toolbar.";
  help.style.cssText = "margin-top:6px;font-size:12px;opacity:0.7;";
  body.appendChild(help);

  const saveRow = g.document.createElement("div");
  saveRow.style.cssText = "margin-top:8px;display:flex;align-items:center;gap:4px;";
  const cb = g.document.createElement("input");
  cb.type = "checkbox";
  cb.id = "mail-compose-paste-save";
  const cbLabel = g.document.createElement("label");
  cbLabel.htmlFor = cb.id;
  cbLabel.textContent = " Save to Address Book as: ";
  const nameInput = g.document.createElement("input");
  nameInput.type = "text";
  nameInput.placeholder = "Name";
  nameInput.spellcheck = false;
  saveRow.append(cb, cbLabel, nameInput);
  body.appendChild(saveRow);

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
  const saveName = cb.checked ? String(nameInput.value || "").trim() : "";
  return { hex, saveName };
}

// The "Save this sender to the Address Book?" dialog (clicking a preview's From
// link for an unknown pubkey). Resolves the entered name or null on cancel.
export async function newCardDialog(prompt: string, defaultName: string): Promise<string | null> {
  const body = g.document.createElement("div");
  const intro = g.document.createElement("div");
  intro.textContent = prompt;
  body.appendChild(intro);
  const nameRow = g.document.createElement("div");
  nameRow.style.marginTop = "8px";
  const lbl = g.document.createElement("label");
  lbl.textContent = "Name: ";
  const nameInput = g.document.createElement("input");
  nameInput.type = "text";
  nameInput.value = defaultName || "";
  nameInput.spellcheck = false;
  nameRow.append(lbl, nameInput);
  body.appendChild(nameRow);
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
  g.addEventListener("pagehide", fn);
  return () => g.removeEventListener("pagehide", fn);
}
