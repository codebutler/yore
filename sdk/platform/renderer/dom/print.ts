// sdk/platform/renderer/dom/print.ts — the browser print seam (#627 Phase 5 stage 2, #862;
// roadmap I15).
//
// Printing means things no DOM-free program can do: injecting a
// document-level `@media print` sheet (once), class-toggling the `<html>`
// element and the nodes that sheet keys on, calling `window.print()`, and
// undoing all of it on `afterprint`.
//
// `printSubtree` is the whole seam: the general "print this widget subtree"
// capability behind the toolkit's `Widget.print()`. It masks with the shared
// rules in `print-styles.ts`, so no app needs a print stylesheet of its own.
// It replaced a per-app `printDocument(host, docCss, …)` that printed a whole
// WINDOW by hiding `body > *:not(.yore-window)` — an assumption that quietly
// stopped holding when windows were reparented under `#yore-screen`, at which
// point Page printed a blank page (verified against `origin/main`). Marking
// the real ancestor chain cannot rot that way.
//
// `runPrint` keeps the original belt-and-braces details: the
// `setTimeout(revert, 0)` (Chromium's `window.print()` is synchronous and
// blocks, so `afterprint` may already have fired by the time the listener is
// installed on some paths) and the swallow-and-clean `catch`.
//
// Debugging aid, per CLAUDE.md's instrument-and-keep rule: with
// `localStorage["yore.print.hold"] = "1"` the sequence applies its classes and
// sheets and then STOPS — no `window.print()`, no revert — until
// `yorePrint.release()`. Headless Chromium has no print dialog and the revert
// runs on the next tick, so without the hold there is nothing left to inspect
// by the time a screenshot or PDF export runs. It is also how the live-UI
// "nothing moved" check is taken.

import { setDevHook } from "../../dev-hooks.ts";
import {
  PRINT_DOC_CLASS,
  PRINT_PATH_CLASS,
  PRINT_SNAPSHOT_CLASS,
  PRINT_STYLE_ID,
  PRINT_TARGET_CLASS,
  printPageCss,
  printSubtreeDocumentCss,
  printSubtreeShadowCss,
} from "./print-styles.ts";
import type { PrintOptions } from "../types.ts";

/** Install or refresh the document-level `@media print` sheet keyed by `id`. */
function injectDocumentStyle(id: string, css: string): void {
  const existing = document.getElementById(id);
  if (existing instanceof HTMLStyleElement) {
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}

let held: (() => void) | null = null;

function holdRequested(): boolean {
  try {
    return localStorage.getItem("yore.print.hold") === "1";
  } catch {
    return false;
  }
}

/**
 * The print choreography: apply, ask the browser to print, revert on
 * `afterprint` / the next tick / a throw. Under the `yore.print.hold` flag the
 * applied state is left standing for inspection and `yorePrint.release()`
 * reverts it. Resolves once the print has ended and the live UI is back.
 */
function runPrint(apply: () => () => void): Promise<void> {
  if (held) {
    held();
    held = null;
  }
  let ended = (): void => {};
  const end = new Promise<void>((resolve) => {
    ended = resolve;
  });
  const applied = apply();
  const revert = () => {
    applied();
    ended();
  };
  if (holdRequested()) {
    held = () => {
      revert();
      held = null;
    };
    setDevHook("yorePrint", {
      release: () => {
        held?.();
      },
      held: () => held !== null,
    });
    console.info("[print] held — call yorePrint.release() to restore the live UI");
    return end;
  }
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    revert();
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
  return end;
}

// One constructed sheet, adopted into every shadow root that has ever hosted a
// printed subtree. Its rules are `@media print`-only, so an adopted copy is
// inert on screen and there is no reason to un-adopt it afterwards.
let shadowSheet: CSSStyleSheet | null = null;

function adoptShadowSheet(root: ShadowRoot): void {
  if (!shadowSheet) {
    shadowSheet = new CSSStyleSheet();
    shadowSheet.replaceSync(printSubtreeShadowCss());
  }
  if (root.adoptedStyleSheets.includes(shadowSheet)) return;
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, shadowSheet];
}

/**
 * Print one subtree of the live UI — the general capability behind the
 * toolkit's `Widget.print()`.
 *
 * Nothing is cloned or captured: the chain of ancestors from `node` up to
 * `<body>` is marked, the shared print sheet hides everything off that chain
 * and un-clamps what is on it, and the browser paginates the subtree where it
 * already stands. That is why an `<input>`'s current value, a `<canvas>`'s
 * pixels and a list that was scrolled all print as shown.
 *
 * The rules only exist inside `@media print`, so the class marks are invisible
 * on screen: no layout jump, no theme flash, no focus change.
 */
export function printSubtree(
  node: HTMLElement,
  options: PrintOptions = {},
  release?: () => void,
): Promise<void> {
  return runPrint(() => {
    injectDocumentStyle(PRINT_STYLE_ID, `${printSubtreeDocumentCss()}\n${printPageCss(options)}`);

    const marked: Element[] = [];
    // Walk out of every shadow root on the way to <body>: the ancestor chain
    // crosses a boundary at each app window (and again inside nested
    // self-contained components), and a document sheet cannot reach inside one.
    let current: Node | null = node.parentNode;
    while (current && current !== document.documentElement) {
      if (current instanceof ShadowRoot) {
        adoptShadowSheet(current);
        current = current.host;
        continue;
      }
      if (current instanceof HTMLElement) {
        current.classList.add(PRINT_PATH_CLASS);
        marked.push(current);
        current = current.parentNode;
        continue;
      }
      break;
    }
    node.classList.add(PRINT_TARGET_CLASS);
    document.documentElement.classList.add(PRINT_DOC_CLASS);

    // The document title is what the browser prints in its page header and
    // offers as the "Save as PDF" filename — a program that names its job gets
    // "Tasks.pdf" instead of the desktop's own title.
    const previousTitle = document.title;
    if (options.title !== undefined) document.title = options.title;

    return () => {
      for (const element of marked) element.classList.remove(PRINT_PATH_CLASS);
      node.classList.remove(PRINT_TARGET_CLASS);
      document.documentElement.classList.remove(PRINT_DOC_CLASS);
      if (options.title !== undefined) document.title = previousTitle;
      release?.();
    };
  });
}

/** Print a canvas bitmap. The canvas renderer has no DOM subtree to mask, so
 *  the snapshot is inserted for the print and removed when it ends. Inline
 *  visibility keeps it off the live desktop; the print sheet reveals it. */
export function printCanvasSnapshot(node: HTMLCanvasElement, options: PrintOptions = {}): void {
  node.classList.add(PRINT_SNAPSHOT_CLASS);
  node.style.visibility = "hidden";
  node.style.position = "fixed";
  node.style.left = "0";
  node.style.top = "0";
  node.setAttribute("aria-hidden", "true");
  node.ownerDocument.body.appendChild(node);
  void printSubtree(node, options, () => {
    node.remove();
  });
}
