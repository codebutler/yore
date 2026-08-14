// sdk/platform/print.ts — the browser print seam (#627 Phase 5 stage 2, #862;
// design Decision 7, "Page's print").
//
// Printing one app window means four things no DOM-free program can do:
// injecting a document-level `@media print` sheet (once), class-toggling the
// `<html>` element and the window frame so that sheet can hide everything
// else, calling `window.print()`, and undoing all of it on `afterprint`.
// Page is the only consumer today; Sheet/Slide are the obvious next ones.
//
// The behaviour is a verbatim move of `js/apps/page/page-window.ts`'s `print()`
// — including its belt-and-braces `setTimeout(cleanup, 0)` (Chromium's
// `window.print()` is synchronous and blocks, so `afterprint` may already have
// fired by the time the listener is installed on some paths) and its
// swallow-and-clean `catch`.

import type { El } from "./dom.ts";

export interface PrintDocumentOpts {
  /** Any element inside the window being printed. Its containing shadow host
   *  and its `.yore-window` frame both get `printingClass`. */
  host: El;
  /** The document-level `@media print` CSS, injected into `<head>` once and
   *  keyed by `styleId` so repeat prints don't stack copies. */
  docCss: string;
  /** The `<style>` element's id — the idempotency key for `docCss`. */
  styleId: string;
  /** Class toggled on `<html>` while printing (scopes `docCss`). */
  docClass: string;
  /** Class toggled on the window frame + shadow host while printing. */
  printingClass: string;
}

// The window-manager's frame selector, inlined as a literal so sdk/platform
// takes no dependency on js/ (same rationale + duplicate as dom.ts's own copy).
const WINDOW_SEL = ".yore-window";

/**
 * Print the window `host` lives in. Returns once the print dialog has been
 * requested; the class/style cleanup runs on `afterprint` (and on the next
 * tick, and on a throw).
 */
export function printDocument(opts: PrintDocumentOpts): void {
  const { docCss, styleId, docClass, printingClass } = opts;
  const node = opts.host.raw;

  if (!document.getElementById(styleId)) {
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = docCss;
    document.head.appendChild(style);
  }

  const rootNode = node.getRootNode();
  const shadowHost = rootNode instanceof ShadowRoot ? rootNode.host : null;
  // `closest()` does NOT cross a shadow boundary, and an app window's body
  // lives inside one — so start the walk from the shadow HOST when there is
  // one, or the window frame never gets its class and the document-level
  // print sheet hides the very window being printed.
  const frame = (shadowHost ?? node).closest(WINDOW_SEL);

  frame?.classList.add(printingClass);
  shadowHost?.classList.add(printingClass);
  document.documentElement.classList.add(docClass);

  const cleanup = () => {
    frame?.classList.remove(printingClass);
    shadowHost?.classList.remove(printingClass);
    document.documentElement.classList.remove(docClass);
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  try {
    window.print();
  } catch (err) {
    console.error("[print] failed:", err);
    cleanup();
  }
  setTimeout(cleanup, 0);
}
