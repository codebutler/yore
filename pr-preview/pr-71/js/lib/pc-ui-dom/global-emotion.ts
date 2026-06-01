import { createInstance } from "/vendor/emotion/emotion.mjs";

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

let css: ((style: object) => string) | null = null;

export function globalCss(style: object): string {
  css ??= createInstance({ key: "pcui-float", container: document.head }).css as (s: object) => string;
  return css(style);
}
