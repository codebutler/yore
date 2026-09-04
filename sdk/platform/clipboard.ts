// Browser clipboard operations exposed as value-level capabilities.

/** Write plain text to the system clipboard, reporting permission failures. */
export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Read plain text from the system clipboard when permission permits. */
export async function readClipboardText(): Promise<string | null> {
  try {
    return (await navigator.clipboard?.readText()) ?? null;
  } catch {
    return null;
  }
}

export interface PortableLinkClipboardPolicy {
  readonly isInternal: (text: string) => boolean;
  readonly toExternal: (text: string) => string;
  readonly fromExternal: (text: string) => string | null;
  readonly onCopied: (text: string) => void;
}

/** Install the PC↔system portable-link copy/paste transform. */
export function installPortableLinkClipboard(policy: PortableLinkClipboardPolicy): () => void {
  const copy = (event: ClipboardEvent): void => {
    const selected = String(window.getSelection?.() ?? "").trim();
    if (selected) policy.onCopied(selected);
    if (!selected || !policy.isInternal(selected)) return;
    event.clipboardData?.setData("text/plain", policy.toExternal(selected));
    event.preventDefault();
  };
  const paste = (event: ClipboardEvent): void => {
    const pasted = event.clipboardData?.getData("text/plain") ?? "";
    const internal = policy.fromExternal(pasted.trim());
    if (!internal) return;
    const target = event.target;
    const field =
      target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null;
    const editable = field || (target instanceof HTMLElement && target.isContentEditable);
    if (!editable) return;
    event.preventDefault();
    if (target instanceof HTMLElement && target.isContentEditable) {
      document.execCommand("insertText", false, internal);
      return;
    }
    if (!field) return;
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? field.value.length;
    field.value = field.value.slice(0, start) + internal + field.value.slice(end);
    const caret = start + internal.length;
    field.setSelectionRange(caret, caret);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  document.addEventListener("copy", copy);
  document.addEventListener("paste", paste);
  return () => {
    document.removeEventListener("copy", copy);
    document.removeEventListener("paste", paste);
  };
}
