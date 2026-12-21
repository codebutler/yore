// mail-window.ts — Mail's retained preview-subtree owner and rich dialogs.
// The preview body swaps plain text or a registered custom-kind widget tree;
// the dialogs cover paste-pubkey and save-sender flows that need structured
// content. No native host or DOM handout remains.

import { mountPreview } from "../../sdk/system/mail/previews.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { Box, Input, Checkbox, type Window, Text } from "../../sdk/gui/toolkit.ts";

// The slice of a mail envelope this driver reads (the full protocol shape
// lives in sdk/system/mail/internal/protocol.js; payload typing is a separate burn-down).
interface EnvelopeSlice {
  kind?: string;
  body?: string;
}

export interface MailPreview {
  setBody(env: unknown): Promise<void>;
  clear(): void;
}

const CUSTOM_KIND_PLACEHOLDER = "This message needs its app to preview. Open that app to view it.";

// A custom-kind body's wire format may contain secrets. Keep it out of the
// preview even while its owning app's renderer is being loaded or has failed.
export function createMailPreview(
  host: Box,
  loadOwnerForKind?: (kind: string) => Promise<void>,
): MailPreview {
  let generation = 0;
  let activeCleanup: (() => void) | null = null;
  const disposeActive = (): void => {
    const cleanup = activeCleanup;
    activeCleanup = null;
    try {
      cleanup?.();
    } catch {
      /* Best-effort teardown of the previous preview subtree. */
    }
  };
  const plainBody = (text: string): void => {
    disposeActive();
    host.replaceChildren([new Box().text(text)]);
  };
  const tryMount = async (kind: string, env: unknown): Promise<(() => void) | null> => {
    try {
      return await mountPreview(host, kind, env);
    } catch {
      console.warn("[mail] preview renderer failed for kind:", kind);
      return null;
    }
  };
  return {
    async setBody(env: unknown) {
      const current = ++generation;
      disposeActive();
      const e = env as EnvelopeSlice | null | undefined;
      if (!e?.kind) {
        plainBody(e?.body || "");
        return;
      }
      const kind = e.kind;
      let mounted = await tryMount(kind, env);
      if (current !== generation) {
        mounted?.();
        return;
      }
      if (!mounted) {
        plainBody(CUSTOM_KIND_PLACEHOLDER);
        if (loadOwnerForKind) {
          try {
            await loadOwnerForKind(kind);
          } catch {
            console.warn("[mail] could not load preview renderer for kind:", kind);
          }
          if (current !== generation) return;
          mounted = await tryMount(kind, env);
          if (current !== generation) {
            mounted?.();
            return;
          }
        }
      }
      if (mounted) {
        activeCleanup = mounted;
      } else {
        plainBody(CUSTOM_KIND_PLACEHOLDER);
      }
    },
    clear() {
      generation++;
      disposeActive();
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

  const saveRow = new Box().mT(8).flexRow().flexWrap("wrap").items("center").gap(6).minW(0);
  const cbWidget = new Checkbox(" Save to Address Book as: ").flexNone();
  const nameInputWidget = new Input({ bare: true }).grow().minW(140);
  nameInputWidget.placeholder("Name");
  nameInputWidget.spellcheck(false);
  saveRow.child(cbWidget);
  saveRow.child(nameInputWidget);
  body.child(saveRow);

  // The dialog focuses the field itself once it is mounted (a focus from a
  // timer could run before the sheet mounts: "widget is not mounted").
  const ok = await customDialog({
    parent,
    title: "Add recipient by pubkey",
    initialFocus: inputWidget,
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
  const nameRow = new Box().mT(8).flexRow().flexWrap("wrap").items("center").gap(6).minW(0);
  nameRow.child(new Text("Name: ").style("inline").flexNone());
  const nameInputWidget = new Input({ bare: true }).grow().minW(140);
  nameInputWidget.value(defaultName || "");
  nameInputWidget.spellcheck(false);
  nameRow.child(nameInputWidget);
  body.child(nameRow);
  const ok = await customDialog({
    parent,
    title: "New card",
    initialFocus: nameInputWidget,
    body,
    okLabel: "Open Card",
    cancelLabel: "Cancel",
  }).result();
  if (!ok) return null;
  return nameInputWidget.getValue().trim();
}
