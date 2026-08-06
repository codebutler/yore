// Central clipboard helper + the "magic" that keeps internal URLs
// portable. Copying an internal URL writes the external web link to the
// system clipboard; pasting an external web link drops the internal URL
// back in. We hook our own copy helper plus the PC tab's copy/paste
// events — not the OS clipboard globally — which is exactly the
// PC↔system boundary we want.

import { isInternalUrl, toExternalLink, fromExternalLink } from "./url-schemes.ts";

// Mirror of the last text pc copied (programmatically via copyText or via a
// selection copy). The system clipboard can't be read synchronously (it's
// permission-gated + async), so this mirror is what surfaces want for a
// best-effort "current clipboard" read — e.g. Linux's /Ctl clipget seam
// (js/guest-ctl). It reflects pc-side copies, not arbitrary
// OS copies made outside the page.
let lastCopied = "";

/** Best-effort current clipboard text (pc-side copies). */
export function getClipboardText() {
  return lastCopied;
}

// `navigator.clipboard` only exists under lib.dom.d.ts (WorkerNavigator has
// no `.clipboard`), so js/apps/** (DOM-free) can't call it directly — these
// two raw seams are for a guest→host/host→guest mirror that hands over
// arbitrary text verbatim, bypassing `copyText`'s internal-URL wrap (Machines'
// basiliskii/qemu backends).

/** Read the system clipboard as plain text — best-effort (permission-gated,
 *  async, unavailable in some contexts). Resolves null on any failure. */
export async function readSystemClipboard(): Promise<string | null> {
  try {
    return (await navigator.clipboard?.readText()) ?? null;
  } catch {
    return null;
  }
}

/** Write raw text to the system clipboard, verbatim (no internal-URL wrap —
 *  see `copyText` for that). Best-effort; swallows failures. */
export async function writeSystemClipboardRaw(text: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(text);
  } catch {
    /* ignore */
  }
}

// Copy `text`, wrapping a bare internal URL into its portable web link.
export async function copyText(text: string) {
  lastCopied = text;
  const out = isInternalUrl(text) ? toExternalLink(text) : text;
  try {
    await navigator.clipboard.writeText(out);
  } catch (e) {
    console.warn("[clipboard] writeText failed:", e);
  }
}

export function initClipboard() {
  // Ctrl/Cmd-C over a selection that is exactly an internal URL → wrap.
  document.addEventListener("copy", (e) => {
    const sel = String(window.getSelection?.() ?? "").trim();
    if (sel) lastCopied = sel; // mirror selection copies too
    if (!sel || !isInternalUrl(sel)) return;
    e.clipboardData?.setData("text/plain", toExternalLink(sel));
    e.preventDefault();
  });

  // Paste of an external web link → insert the unwrapped internal URL.
  document.addEventListener("paste", (e) => {
    const pasted = e.clipboardData?.getData("text/plain") ?? "";
    const inner = fromExternalLink(pasted.trim());
    if (!inner) return;
    const el = e.target;
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
    const editable = field || (el instanceof HTMLElement && el.isContentEditable);
    if (!editable) return;
    e.preventDefault();
    if (el instanceof HTMLElement && el.isContentEditable) {
      document.execCommand("insertText", false, inner);
    } else if (field) {
      const start = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? field.value.length;
      field.value = field.value.slice(0, start) + inner + field.value.slice(end);
      const caret = start + inner.length;
      field.setSelectionRange(caret, caret);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}
