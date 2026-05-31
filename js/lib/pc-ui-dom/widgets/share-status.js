// ShareStatus — pc-ui widget. The collab-session status chip that
// document apps (Text, Page, Sheet, Slide, Paint) drop into their
// statusbar; clicking it toggles the share-info dialog. Absorbed from
// the former <cb-share-status> custom-element + css/cb-share-status.css
// pair: the element tag survives as an inert marker (apps already drive
// it imperatively via `entry.shareStatusEl.set({...})` /
// `.clear()`, and that contract is preserved verbatim), but the
// styling now lives here.
//
// Public API:
//   ShareStatus({
//     variant?: "default",          // single-shape today; here for the
//                                   // future mini/badge variants
//     hidden?: boolean,             // start hidden until set() fires
//     className?: string,           // legacy passthrough
//     ref?: (el) => void,           // app wires the click handler here
//   })
//
// Imperative API on the returned element (installed in ref() so apps
// see the same contract whether they go through this widget or call
// `document.createElement("cb-share-status")` directly):
//
//   el.set({ role?: 'host'|'peer', state?: string, memberCount?: number,
//            hostName?: string })
//   el.clear()
//
// Labels (the "· N here" count is shown only once someone else has joined,
// i.e. memberCount > 1):
//   host                → "Collab" / "Collab · N here"
//   peer + connecting   → "Connecting…"
//   peer + connected    → "hosted by X ✓" / "hosted by X ✓ · N here"
//   peer + disconnected → "Disconnected"
//
// State emphasis (dim while connecting, prominent when disconnected)
// rides on the data-state attribute the set() helper writes — the
// styling for each state lives in SHARE_STATUS_CSS below.

import { h } from "../renderer.js";
import { injectGlobalCss } from "../inject-global.js";
import { applyIconMaskStyle } from "../../pc-ui-recipes/icon.js";

// ── Global chrome CSS ───────────────────────────────────────────────
// Verbatim port of css/cb-share-status.css, with :host rules rewritten
// to the `cb-share-status` tag selector since there's no per-element
// shadow anymore.

const SHARE_STATUS_CSS = `
cb-share-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  /* Always sit flush-right in the statusbar's flex row, regardless of
     where the app places it among the other status chips. */
  margin-left: auto;
  /* Clickable — toggles the share-info dialog (app wires the handler). */
  cursor: var(--cursor-pointer);
  /* Stand out as a live badge, not just dim status text. */
  color: rgb(var(--c-share));
  background: rgb(var(--c-share) / 0.15);
  border: 1px solid rgb(var(--c-share) / 0.45);
  padding: 1px 6px;
}

cb-share-status:hover { background: rgb(var(--c-share) / 0.25); }

cb-share-status .px-icon {
  width: 14px;
  height: 14px;
}

cb-share-status .cb-share-status-label {
  font-size: 12px;
}

/* Peer still negotiating — subdued. */
cb-share-status[data-state="connecting"] {
  color: rgb(var(--c-share) / 0.7);
  background: rgb(var(--c-share) / 0.08);
  border-color: rgb(var(--c-share) / 0.25);
  font-style: italic;
}

/* Host dropped — amber alarm. */
cb-share-status[data-state="disconnected"] {
  color: rgb(var(--c-warn));
  background: rgb(var(--c-warn) / 0.15);
  border-color: rgb(var(--c-warn) / 0.45);
}
cb-share-status[data-state="disconnected"]:hover {
  background: rgb(var(--c-warn) / 0.25);
}

cb-share-status[hidden] { display: none; }
`;

injectGlobalCss(SHARE_STATUS_CSS);

// Constructable sheet for shadow-root adoption — added to
// `appBaseSheets` in app-styles.js so every isolated app window styles
// the chip identically. Same dual-publish pattern as `emptySheet()` /
// `chromeSheet()`.
let _shareStatusSheet = null;
export function shareStatusSheet() {
  if (_shareStatusSheet) return _shareStatusSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(SHARE_STATUS_CSS);
  } catch {
    sheet.replace(SHARE_STATUS_CSS).catch(() => {});
  }
  _shareStatusSheet = sheet;
  return _shareStatusSheet;
}

// ── Imperative API installation ──────────────────────────────────────
// Called from the element's ref hook so the methods are in place before
// the app's own ref callback runs (apps stash the element and start
// driving set()/clear() right away). Idempotent — re-installing on an
// already-wired element is a no-op.

function installShareStatusApi(el) {
  if (el._pcuiShareStatusWired) return;
  el._pcuiShareStatusWired = true;

  // Internal scaffolding — built on first set() so an unused chip
  // doesn't carry the glyph + label DOM. Once built, subsequent calls
  // reuse the children.
  let glyph = null;
  let label = null;
  function build() {
    if (glyph) return;
    glyph = document.createElement("span");
    applyIconMaskStyle(glyph, "handshake");
    glyph.setAttribute("aria-hidden", "true");
    label = document.createElement("span");
    label.className = "cb-share-status-label";
    el.append(glyph, label);
  }

  el.set = function set(opts = {}) {
    build();
    const { role = "host", state = "connected", memberCount = 1, hostName = "" } = opts;
    // Only surface a count once someone else is actually here.
    const here = memberCount > 1 ? ` · ${memberCount} here` : "";
    let text;
    if (role === "host") text = `Collab${here}`;
    else if (state === "connecting") text = "Connecting…";
    else if (state === "connected")
      text = (hostName ? `hosted by ${hostName} ✓` : "Connected") + here;
    else text = "Disconnected";
    label.textContent = text;
    el.dataset.state = role === "host" ? "hosting" : state;
    el.hidden = false;
  };

  el.clear = function clear() {
    el.hidden = true;
    el.removeAttribute("data-state");
  };
}

// ── Widget ───────────────────────────────────────────────────────────

/**
 * @param {{
 *   variant?: "default",
 *   hidden?: any,
 *   className?: any,
 *   class?: any,
 *   ref?: (el: HTMLElement) => void,
 * } | undefined} props
 */
export function ShareStatus(props) {
  const { hidden, className, class: classAlias, ref } = props || {};
  return h("cb-share-status", {
    class: className ?? classAlias,
    hidden,
    ref: (el) => {
      installShareStatusApi(el);
      if (typeof ref === "function") ref(el);
    },
  });
}
