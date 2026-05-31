// Global form-control styling — the OS-aesthetic input/textarea/select/
// button/range chrome that USED to live in css/base.css.
//
// Why this module exists:
//   - Before Phase 4 every form-control rule was a global selector in
//     base.css, adopted into every app shadow root via app-styles.js.
//   - Phase 4 demolished base.css. The TextField/TextArea/Slider/Checkbox/
//     Radio/Select/Button widgets render plain <input>/<textarea>/<select>/
//     <button> elements (no custom-element wrapper), so the styling can't
//     live ON the widget's host class — it has to be a global selector
//     that catches every form control in the document.
//   - The selectors are kept exactly as they were in base.css so every
//     existing app-side rule (`.write-toolbar input`, `button.filter-btn`,
//     etc.) continues to match without an audit pass.
//
// What's here:
//   - Text-shaped <input> + <textarea> + <select> chrome (font, border,
//     padding, focus outline, disabled state, ::placeholder color).
//   - <input type="checkbox|radio"> accent-color + UA-margin reset.
//   - <input type="range"> custom track + thumb (WebKit + Firefox).
//   - <button> default chrome + variants (data-compact, data-kind=primary/
//     danger/ghost).
//   - <progress> retro accent bar.
//   - Mobile sizing overrides (html.mobile …).
//
// Two publication surfaces:
//   - injectGlobalCss(FORM_CONTROL_CSS) at module load → lands in
//     <head> so document-level form controls (dialogs floated into
//     document.body, file picker, etc.) match.
//   - formControlsSheet() → constructable CSSStyleSheet for shadow-root
//     adoption (every app's shadow root needs these rules too, since the
//     global <head> sheet can't cross the boundary). Picked up by
//     app-styles.js's appBaseSheets().

import { injectGlobalCss } from "../pc-ui-dom/inject-global.js";

const FORM_CONTROL_CSS = `
/* ── Text-shaped inputs / textarea / select ───────────────────────── */
input[type="text"],
input[type="password"],
input[type="email"],
input[type="search"],
input[type="number"],
input[type="tel"],
input[type="url"],
input[type="date"],
input[type="time"],
input[type="datetime-local"],
input[type="month"],
input[type="week"],
textarea,
select {
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.9);
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  padding: 4px 6px;
  box-sizing: border-box;
}
/* Apps with body-text textareas (Stickies/Notes-style editors) opt into
   a different face themselves; the global default keeps VT323 in sync
   with the rest of the form chrome. */
input::placeholder, textarea::placeholder { color: rgb(var(--c-fg) / 0.4); }
input:focus, textarea:focus, select:focus {
  outline: 1px solid rgb(var(--c-accent) / 0.6);
  outline-offset: -1px;
}
input:disabled, textarea:disabled, select:disabled {
  opacity: 0.55;
  cursor: var(--cursor-not-allowed);
}

/* ── Checkbox / radio ─────────────────────────────────────────────── */
input[type="checkbox"], input[type="radio"] {
  accent-color: rgb(var(--c-accent) / 0.9);
  /* Zero the UA margin (Chromium ships \`margin: 3px 3px 3px 4px\`). The
     targeted reset in reset.css intentionally skips form controls, but
     checkbox/radio rows in lists (Calendar categories, Buddies prefs,
     the saver pool) were spaced against the old \`* { margin: 0 }\`;
     without this they shift a few px per row. Gaps to the label come
     from flex/layout, not this margin, so zeroing it restores the
     intended snug spacing. */
  margin: 0;
}

/* ── Range slider ─────────────────────────────────────────────────── */
/* Pixel-art look matching the rest of the form chrome. Reset native
   appearance, then style the track + thumb for both WebKit and Firefox.
   Square thumb, no rounding, hard accent fill on the track. Hover/active
   feedback via the thumb only. */
input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
  cursor: var(--cursor-pointer);
  height: 18px;
  padding: 0;
  margin: 0 4px;
  vertical-align: middle;
}
input[type="range"]::-webkit-slider-runnable-track {
  height: 4px;
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  box-sizing: border-box;
}
input[type="range"]::-moz-range-track {
  height: 4px;
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  box-sizing: border-box;
}
input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 10px;
  height: 14px;
  background: rgb(var(--c-accent) / 0.9);
  border: 1px solid rgb(var(--c-fg) / 0.4);
  margin-top: -6px;       /* center on the 4px track */
  cursor: var(--cursor-pointer);
}
input[type="range"]::-moz-range-thumb {
  width: 10px;
  height: 14px;
  background: rgb(var(--c-accent) / 0.9);
  border: 1px solid rgb(var(--c-fg) / 0.4);
  border-radius: 0;
  cursor: var(--cursor-pointer);
}
input[type="range"]:hover::-webkit-slider-thumb  { background: rgb(var(--c-accent)); }
input[type="range"]:hover::-moz-range-thumb       { background: rgb(var(--c-accent)); }
input[type="range"]:active::-webkit-slider-thumb { background: rgb(var(--c-accent)); cursor: var(--cursor-grabbing); }
input[type="range"]:active::-moz-range-thumb      { background: rgb(var(--c-accent)); cursor: var(--cursor-grabbing); }
input[type="range"]:focus { outline: none; }
input[type="range"]:focus-visible::-webkit-slider-thumb {
  outline: 1px solid rgb(var(--c-accent) / 0.7);
  outline-offset: 1px;
}
input[type="range"]:focus-visible::-moz-range-thumb {
  outline: 1px solid rgb(var(--c-accent) / 0.7);
  outline-offset: 1px;
}
input[type="range"]:disabled {
  opacity: 0.45;
  cursor: var(--cursor-not-allowed);
}

/* ── Button ───────────────────────────────────────────────────────── */
/* Default <button> look; apps that want a plain look use .filter-btn
   or their own class. */
button {
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.05em;
  color: rgb(var(--c-fg) / 0.9);
  background: var(--bg-button);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  padding: 3px 12px;
  line-height: 18px;
  cursor: var(--cursor-pointer);
}
button:hover  { background: rgb(var(--c-accent) / 0.1); }
button:active { background: rgb(var(--c-accent) / 0.18); }
button:disabled { opacity: 0.45; cursor: var(--cursor-not-allowed); background: var(--bg-button); }

/* Button variants. Use these on plain <button> elements to avoid
   per-app classes for the same look:
     <button data-compact>          — toolbar-height button (22px tall)
     <button data-kind="primary">   — accent-bg, white-ish text
     <button data-kind="danger">    — red border + text, red tint
     <button data-kind="ghost">     — transparent until hover (text-link feel)
   Variants compose (e.g. data-compact data-kind="danger" for Internals'
   compact Kill button). */
button[data-compact] {
  padding: 0 10px;
  height: 22px;
  line-height: 1;
}
button[data-kind="primary"] {
  background: rgb(var(--c-accent) / 0.5);
  border-color: rgb(var(--c-accent) / 0.8);
  color: rgb(var(--c-fg));
}
button[data-kind="primary"]:hover  { background: rgb(var(--c-accent) / 0.6); }
button[data-kind="primary"]:active { background: rgb(var(--c-accent) / 0.7); }
button[data-kind="danger"] {
  border-color: rgb(220 80 80 / 0.7);
  background: rgb(220 80 80 / 0.12);
  color: rgb(220 80 80 / 0.95);
}
button[data-kind="danger"]:hover  { background: rgb(220 80 80 / 0.25); }
button[data-kind="danger"]:active { background: rgb(220 80 80 / 0.4); }
button[data-kind="ghost"] {
  background: transparent;
  border-color: transparent;
}
button[data-kind="ghost"]:hover  { background: rgb(var(--c-accent) / 0.1); border-color: rgb(var(--c-accent) / 0.3); }

/* ── Progress bar ─────────────────────────────────────────────────── */
/* Flat retro progress bar — accent-tinted track and value. Mirrors the
   network module's div-based bar but works on real <progress> elements
   so a11y semantics stay intact. Apps can override width/height locally
   (the wire library tagged-bar is 140×8, transfer rows are 100%×8). */
progress {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 8px;
  background: rgb(var(--c-accent) / 0.08);
  border: 1px solid rgb(var(--c-accent) / 0.35);
  border-radius: 0;
  overflow: hidden;
  vertical-align: middle;
}
progress::-webkit-progress-bar { background: rgb(var(--c-accent) / 0.08); }
progress::-webkit-progress-value {
  background: rgb(var(--c-accent) / 0.55);
  transition: width 0.2s linear;
}
progress::-moz-progress-bar { background: rgb(var(--c-accent) / 0.55); }
/* Indeterminate progress (no \`value\`) — animated diagonal hatch. */
progress:not([value])::-webkit-progress-bar {
  background: repeating-linear-gradient(
    -45deg,
    rgb(var(--c-accent) / 0.08) 0 6px,
    rgb(var(--c-accent) / 0.25) 6px 12px
  );
}

/* ── Mobile defaults ──────────────────────────────────────────────── */
/* Inputs/textareas/buttons are sized for a fingertip by default — the
   buddies sign-on input + button were the reference. Apps that want
   the desktop compact look on mobile can still override per-scope, but
   most should just inherit these. */
html.mobile input[type="text"],
html.mobile input[type="password"],
html.mobile input[type="email"],
html.mobile input[type="search"],
html.mobile input[type="number"],
html.mobile input[type="tel"],
html.mobile input[type="url"],
html.mobile input[type="date"],
html.mobile input[type="time"],
html.mobile input[type="datetime-local"],
html.mobile input[type="month"],
html.mobile input[type="week"],
html.mobile textarea,
html.mobile select {
  font-size: 18px;
  padding: 10px 12px;
  min-height: 44px;
}
html.mobile textarea {
  min-height: 88px;
}
html.mobile button {
  font-size: 16px;
  padding: 10px 18px;
  min-height: 44px;
  line-height: 1;
}
`;

// Inject globally so document-level form controls (dialogs in document.body,
// file picker overlays, etc.) pick up the chrome.
injectGlobalCss(FORM_CONTROL_CSS);

// Constructable sheet for shadow-root adoption — app-styles.js adopts this
// into every app's shadow root so form controls INSIDE app windows get the
// same chrome (the global <head> sheet can't cross the boundary). Built
// lazily so headless `bun test` environments (no CSSStyleSheet constructor)
// don't pay the parse cost.
let _sheet = null;
export function formControlsSheet() {
  if (_sheet) return _sheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(FORM_CONTROL_CSS);
  } catch {
    sheet.replace(FORM_CONTROL_CSS).catch(() => {});
  }
  _sheet = sheet;
  return _sheet;
}
