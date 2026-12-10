// The clipboard's boot hook and its one piece of state: the mirror of the
// last text the desktop copied, which sdk/system/clipboard.ts reads and writes.
//
// Under internal/: not public API, and never read by the Wren binding
// generator (.claude/rules/wren.md § One public API).

import { isInternalUrl, toExternalLink, fromExternalLink } from "../../urls.ts";
import { installPortableLinkClipboard, type ClipboardData } from "../../../platform/clipboard.ts";

// Mirror of the last text pc copied (programmatically via copyText or via a
// selection copy). The system clipboard can't be read synchronously (it's
// permission-gated + async), so this mirror is what surfaces want for a
// best-effort "current clipboard" read — e.g. Linux's /Ctl clipget seam
// (sdk/lib/emulator/internal/guest-ctl). It reflects pc-side copies, not arbitrary OS copies made
// outside the page.
let lastCopied = "";
let lastCopiedSnapshot: ClipboardData | null = null;
const copyListeners = new Set<(text: string) => void>();

function cloneClipboardData(data: ClipboardData): ClipboardData {
  if (!data.mimes) {
    return {
      ...(data.text !== undefined ? { text: data.text } : {}),
      ...(data.html !== undefined ? { html: data.html } : {}),
    };
  }
  const mimes: Record<string, Uint8Array> = {};
  for (const [mime, bytes] of Object.entries(data.mimes)) {
    mimes[mime] = new Uint8Array(bytes);
  }
  return {
    ...(data.text !== undefined ? { text: data.text } : {}),
    ...(data.html !== undefined ? { html: data.html } : {}),
    mimes,
  };
}

/** The text the desktop last copied ("" before any copy). */
export function lastCopiedText(): string {
  return lastCopied;
}

/** The last multi-MIME clipboard snapshot this desktop copied, or null. */
export function lastCopiedData(): ClipboardData | null {
  if (lastCopiedSnapshot) return cloneClipboardData(lastCopiedSnapshot);
  return lastCopied ? { text: lastCopied } : null;
}

/** Subscribes to explicit copies made on this desktop (not remote echoes). */
export function onClipboardCopied(listener: (text: string) => void): () => void {
  copyListeners.add(listener);
  return () => {
    copyListeners.delete(listener);
  };
}

/** Records text as the desktop's last copy and notifies local copy listeners. */
export function rememberCopied(text: string): void {
  lastCopied = text;
  lastCopiedSnapshot = text ? { text } : null;
  for (const listener of copyListeners) {
    try {
      listener(text);
    } catch (error) {
      console.warn("[clipboard] copy listener failed", error);
    }
  }
}

/** Records text copied from a remote peer without echoing back to listeners. */
export function rememberCopiedSilent(text: string): void {
  lastCopied = text;
  lastCopiedSnapshot = text ? { text } : null;
}

/** Records a PNG image copied by this desktop for best-effort offline/permission fallback. */
export function rememberCopiedImage(png: Uint8Array): void {
  lastCopiedSnapshot = png.byteLength > 0 ? { mimes: { "image/png": new Uint8Array(png) } } : null;
}

/** Records a multi-MIME snapshot copied by this desktop (or a focused guest). */
export function rememberCopiedData(
  data: ClipboardData,
  options: { readonly notifyText?: boolean } = {},
): void {
  lastCopiedSnapshot = cloneClipboardData(data);
  if (data.text !== undefined) {
    lastCopied = data.text;
    if (options.notifyText !== false) {
      for (const listener of copyListeners) {
        try {
          listener(data.text);
        } catch (error) {
          console.warn("[clipboard] copy listener failed", error);
        }
      }
    }
  }
}

/** Installs the copy/paste link transform (boot only). */
export function initClipboard(): () => void {
  return installPortableLinkClipboard({
    isInternal: isInternalUrl,
    toExternal: toExternalLink,
    fromExternal: fromExternalLink,
    onCopied: rememberCopied,
  });
}
