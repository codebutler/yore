// mail-window.ts — Mail's retained preview-subtree owner and rich dialogs.
// The preview body swaps plain text or a registered custom-kind widget tree;
// the dialogs cover paste-pubkey and save-sender flows that need structured
// content. No native host or DOM handout remains.

import { getPreviewRenderer } from "../../sdk/system/mail/previews.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { Box, Input, Checkbox, type Window, Text } from "../../sdk/gui/toolkit.ts";

// The slice of a mail envelope this driver reads (the full protocol shape
// lives in sdk/system/mail/internal/protocol.js; payload typing is a separate burn-down).
interface EnvelopeSlice {
  kind?: string;
  body?: string;
}

export interface MailPreview {
  setBody(env: unknown): void;
  clear(): void;
}

// Fill the preview-body slot with a registered custom-kind widget tree when
// available, otherwise a retained plain-text box.
export function createMailPreview(host: Box): MailPreview {
  const plainBody = (text: string): void => {
    host.replaceChildren([new Box().text(text)]);
  };
  return {
    setBody(env: unknown) {
      const e = env as EnvelopeSlice | null | undefined;
      const renderer = e?.kind ? getPreviewRenderer(e.kind) : null;
      if (renderer) {
        try {
          host.replaceChildren([renderer(env)]);
        } catch (err) {
          console.error("[mail] preview renderer threw:", err);
          plainBody(e?.body || "");
        }
      } else {
        plainBody(e?.body || "");
      }
    },
    clear() {
      host.clearChildren();
    },
  };
}

// The "Add recipient by pubkey" dialog: a hex field + an optional
// "save to Address Book as <name>" row. Resolves the entered values or null.
// `parent` is the mailbox window these forms are raised from, so they open as
// sheets on it rather than blocking the whole desktop.
export async function pubkeyDialog(
  parent: Window | null,
): Promise<{ hex: string; saveName: string } | null> {
  // Toolkit widgets — the classic `.mail-compose-paste-input` class was
  // never actually styled by any stylesheet (dead CSS; inline cssText did
  // all the work), so the bare widget defaults reproduce exactly what
  // painted.
  const body = new Box();
  const inputWidget = new Input({ bare: true }).w("100%").boxBorder();
  inputWidget.placeholder("64 hex characters");
  inputWidget.spellcheck(false);
  body.child(inputWidget);
  body.child(
    new Box()
      .mT(6)
      .size(12)
      .opacity(0.7)
      .text("Ask the recipient to copy their Mail address from the Mail toolbar."),
  );

  const saveRow = new Box().mT(8).flexRow().items("center").gap(4);
  const cbWidget = new Checkbox(" Save to Address Book as: ");
  const nameInputWidget = new Input({ bare: true });
  nameInputWidget.placeholder("Name");
  nameInputWidget.spellcheck(false);
  saveRow.child(cbWidget);
  saveRow.child(nameInputWidget);
  body.child(saveRow);

  setTimeout(() => inputWidget.focus(), 0);
  const ok = await customDialog({
    parent,
    title: "Add recipient by pubkey",
    body,
    okLabel: "Add",
    cancelLabel: "Cancel",
  }).result();
  if (!ok) return null;
  const hex = inputWidget.getValue().trim().toLowerCase();
  const saveName = cbWidget.isChecked() ? nameInputWidget.getValue().trim() : "";
  return { hex, saveName };
}

// The "Save this sender to the Address Book?" dialog (clicking a preview's From
// link for an unknown pubkey). Resolves the entered name or null on cancel.
export async function newCardDialog(
  prompt: string,
  defaultName: string,
  parent: Window | null,
): Promise<string | null> {
  const body = new Box();
  body.child(new Box().text(prompt));
  const nameRow = new Box().mT(8);
  nameRow.child(new Text("Name: ").style("inline"));
  const nameInputWidget = new Input({ bare: true });
  nameInputWidget.value(defaultName || "");
  nameInputWidget.spellcheck(false);
  nameRow.child(nameInputWidget);
  body.child(nameRow);
  setTimeout(() => nameInputWidget.focus(), 0);
  const ok = await customDialog({
    parent,
    title: "New card",
    body,
    okLabel: "Open Card",
    cancelLabel: "Cancel",
  }).result();
  if (!ok) return null;
  return nameInputWidget.getValue().trim();
}
