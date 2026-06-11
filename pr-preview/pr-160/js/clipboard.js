// Central clipboard helper + the "magic" that keeps internal URLs
// portable. Copying an internal URL writes the external web link to the
// system clipboard; pasting an external web link drops the internal URL
// back in. We hook our own copy helper plus the PC tab's copy/paste
// events — not the OS clipboard globally — which is exactly the
// PC↔system boundary we want.

import { isInternalUrl, toExternalLink, fromExternalLink } from "./url-schemes.js";

// Mirror of the last text pc copied (programmatically via copyText or via a
// selection copy). The system clipboard can't be read synchronously (it's
// permission-gated + async), so this mirror is what surfaces want for a
// best-effort "current clipboard" read — e.g. Linux's /Ctl/clipboard
// (js/vfs/backends/ctl-device.js). It reflects pc-side copies, not arbitrary
// OS copies made outside the page.
let lastCopied = "";

/** Best-effort current clipboard text (pc-side copies). */
export function getClipboardText() {
  return lastCopied;
}

// Copy `text`, wrapping a bare internal URL into its portable web link.
export async function copyText(text) {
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
    const el = /** @type {any} */ (e.target);
    const editable =
      el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    if (!editable) return;
    e.preventDefault();
    if (el.isContentEditable) {
      document.execCommand("insertText", false, inner);
    } else {
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      el.value = el.value.slice(0, start) + inner + el.value.slice(end);
      const caret = start + inner.length;
      el.setSelectionRange(caret, caret);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}
