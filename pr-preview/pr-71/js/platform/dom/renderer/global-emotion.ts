import { createInstance } from "/vendor/emotion/emotion.mjs";
import type { CSSObject } from "./emotion-css.ts";

// Emotion instance for BODY-MOUNTED floaters — popovers, menus, context menus,
// modal dialogs — that render into document.body, OUTSIDE any app's per-window
// shadow root. Their hashed classes must land in a GLOBALLY visible <style>
// (document.head); a shadow-scoped instance's <style> can't reach content that
// lives outside that shadow. Theme tokens (--c-* on :root) inherit to body
// content for free, so a floater still themes correctly. (CLAUDE.md §App
// isolation: body-mounted floaters adopt their CSS globally — an
// adoptedStyleSheets/head emotion instance, never a shadow app sheet.)
//
// Host-realm code (pc-ui-dom). Lazy singleton — created on FIRST use, not at
// module load, so this module imports clean headless (bun) without touching
// document. One instance is shared across all floaters (emotion hashes are
// unique, so no cross-floater collision).

// Minimal structural type for the emotion instance we actually use.
interface EmotionLike {
  css(style: CSSObject): string;
  injectGlobal(style: string): void;
}

let instance: EmotionLike | null = null;

function getInstance(): EmotionLike {
  if (instance === null) {
    // createInstance returns any (vendor bundle carries // @ts-nocheck); cast
    // to the narrowest structural type covering the one method we call.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    instance = createInstance({ key: "pcui-float", container: document.head }) as EmotionLike;
  }
  return instance;
}

export function globalCss(style: CSSObject): string {
  return getInstance().css(style);
}

/** Inject a raw CSS string (e.g. @keyframes) into document.head via the global emotion instance. */
export function injectGlobalCss(css: string): void {
  getInstance().injectGlobal(css);
}
