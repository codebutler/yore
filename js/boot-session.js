// Boot session: the full-screen curtain shown during boot, plus the
// mobile-resolution warning and the Win2000-style login panel rendered on it.
// The curtain covers (and disables) the desktop until the user proceeds.
//
// The login + warning panels are mountWindow MODAL windows (hosted in a native
// <dialog> for the backdrop/focus-trap, sharing the unified window chrome)
// rendered on top of the opaque curtain — so boot/login uses the same modal
// primitive as the rest of the OS instead of hand-rolling panel chrome. The
// curtain itself stays bespoke: it's mounted synchronously at the very top of
// bootstrap (before anything is built) and is opaque, which the modal's dim
// backdrop doesn't replace. This is system chrome, not an app — module-level
// state for the live curtain is intentional (the no-module-state rule is for
// apps).

import { isMobile } from "./mobile.js";
import { loadOrCreate, setScreenName, current } from "./identity.js";
import { pushHandler } from "./keyboard.js";
import { autogenScreenName } from "./screen-names.js";
import { mountWindow } from "./app-mount.js";
import { importCss } from "./css-import.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";
import { dialogSheet } from "./dialog.js";
import { applyIconMaskStyle } from "./lib/pc-ui-recipes/icon.js";

// Boot chrome — the .boot-curtain rules style a light-DOM `<div>` mounted
// directly under <body>, and the .boot-text/.boot-field/.boot-checkbox/
// .boot-shuffle rules style content inside the boot panels' modal window
// shadow roots. So this sheet has to land in BOTH places: injected globally
// for the curtain, and also exposed as a constructable sheet for the shadow.
// Selectors unchanged from the former css/boot-session.css.
const BOOT_CSS = `
/* Boot session — full-screen curtain shown during boot (and for "Log Off").
   Covers and disables the desktop until the user proceeds. Mirrors
   cb-dialog's chrome vocabulary (VT323, accent borders, scanline texture). */

.boot-curtain {
  position: fixed;
  inset: 0;
  z-index: 100000; /* above the z-index:10000 full-window game/effect layer */
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 1;
  transition: opacity 200ms ease-out;
  background:
    repeating-linear-gradient(
      0deg,
      transparent 0px, transparent 1px,
      rgb(var(--c-accent) / 0.04) 1px, rgb(var(--c-accent) / 0.04) 2px
    ),
    linear-gradient(160deg, rgb(var(--c-accent) / 0.40), var(--bg-window));
}
/* Used by makeCurtain() for the Log Off re-entry path — not during initial boot. */
.boot-curtain.fade-in  { opacity: 0; }
.boot-curtain.visible  { opacity: 1; }
.boot-curtain.closing  { opacity: 0; }

/* The login / warning panels are mountWindow modal windows now (chrome +
   backdrop come from cb-window + the modal host; body/buttons from
   .cb-dialog-body / .cb-dialog-buttons). Only the curtain and the form-field
   styling below are boot-specific. */

.boot-text { margin: 0 0 12px; }

.boot-field-label { display: block; margin-bottom: 4px; font-size: 16px; }
.boot-field { width: 100%; box-sizing: border-box; }

/* Username field + re-roll button on one row. */
.boot-field-row { display: flex; gap: 6px; align-items: stretch; }
.boot-field-row .boot-field { flex: 1 1 auto; width: auto; }
.boot-shuffle {
  flex: 0 0 auto;
  min-width: 0;
  padding: 0 9px;
  font-size: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.boot-checkbox {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 16px;
  cursor: var(--cursor-pointer);
}
`;

injectGlobalCss(BOOT_CSS);

// Constructable copy for the modal shadow root (login form / warning text are
// inside the shadow; globally-injected rules can't reach them). Built lazily
// so we don't pay the parse cost in headless environments where CSSStyleSheet
// might be unavailable.
let _bootShadowSheet = null;
function bootShadowSheet() {
  if (_bootShadowSheet) return _bootShadowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(BOOT_CSS);
  } catch {
    sheet.replace(BOOT_CSS).catch(() => {});
  }
  _bootShadowSheet = sheet;
  return _bootShadowSheet;
}

// Boot panels render their body (login form / warning) in the modal window's
// shadow root, so the body styling — cb-dialog.css (.cb-dialog-body / buttons)
// and the boot field styles above — is adopted there via `styles`.
const bootShadow = bootShadowSheet();
const bootSheets = [
  ...(dialogSheet() ? [dialogSheet()] : []),
  ...(bootShadow ? [bootShadow] : []),
];

const MOBILE_WARN_KEY = "cb.boot.mobileWarningDismissed";

let bootCurtain = null;

// Synchronously mount the opaque boot curtain. Called at the very top of
// the bootstrap so the desktop builds behind it with no flash.
export function mountBootCurtain() {
  bootCurtain = document.createElement("div");
  bootCurtain.className = "boot-curtain visible";
  document.body.appendChild(bootCurtain);
  return bootCurtain;
}

function removeCurtain(c) {
  c.classList.add("closing");
  setTimeout(() => c.remove(), 220);
}

function makeCurtain() {
  const c = document.createElement("div");
  c.className = "boot-curtain fade-in";
  document.body.appendChild(c);
  requestAnimationFrame(() => {
    c.classList.remove("fade-in");
    c.classList.add("visible");
  });
  return c;
}

// Mount a boot panel as a modal window (shared chrome + native-dialog backdrop)
// on top of the opaque curtain. `bodyEl` + `btns` go in the window body; the
// returned window's teardown is on win._modalTeardown. Dismiss hooks
// (Esc/backdrop/×) route to onDismiss unless null (a required panel can't be
// dismissed except by its own action). noClose hides the titlebar × button.
function mountPanel({ title, bodyEl, btns, noClose = false, onDismiss = null }) {
  return mountWindow({
    app: "boot",
    title,
    classNames: "cb-dialog",
    modal: true,
    noMinimize: true,
    noMaximize: true,
    noResize: true,
    noTaskButton: true,
    noActivate: true,
    noClose,
    styles: bootSheets,
    body: [bodyEl, btns],
  }).then((win) => {
    /** @type {any} */ (win)._onDialogDismiss = onDismiss || (() => {});
    /** @type {any} */ (win)._closeAction = onDismiss || (() => {});
    return win;
  });
}

// Win2000-style logon. required:true (boot) → no Cancel, no titlebar ×, Esc
// inert; field pre-filled with a randomly generated screen name (classic
// chat-client style) so the user can accept it or type over it. required:false
// (Log Off) → Cancel button + dismissable; field pre-filled with the current
// name. The field is always pre-populated and selected. When called without a
// curtain (Log Off), creates and tears down its own curtain.
export function showLogin({ required = true, curtain = null } = {}) {
  const ownCurtain = !curtain;
  const c = curtain || makeCurtain();
  return new Promise((resolve) => {
    const bodyEl = document.createElement("div");
    bodyEl.className = "cb-dialog-body";

    const fieldId = "boot-login-name-" + Math.random().toString(36).slice(2, 8);
    const label = document.createElement("label");
    label.className = "boot-field-label";
    label.textContent = "User name:";
    label.htmlFor = fieldId;
    const input = document.createElement("input");
    input.id = fieldId;
    input.type = "text";
    input.className = "cb-input-flat boot-field";
    // Pre-populate: Log Off keeps the current name; first-run boot seeds a
    // random one. Either way the field is non-empty (so Log On is enabled)
    // and selected, so the user can accept or type over it.
    const existing = !required ? current()?.screenName || "" : "";
    input.value = existing || autogenScreenName();

    // Re-roll button: cycle through period-correct random screen names so the
    // user can shop for one by clicking instead of typing.
    const shuffle = document.createElement("button");
    shuffle.type = "button";
    shuffle.className = "cb-dialog-btn boot-shuffle";
    shuffle.setAttribute("aria-label", "Random name");
    shuffle.setAttribute("data-tooltip", "Random name");
    const shuffleIcon = document.createElement("span");
    applyIconMaskStyle(shuffleIcon, "shuffle-hn");
    shuffle.appendChild(shuffleIcon);

    const fieldRow = document.createElement("div");
    fieldRow.className = "boot-field-row";
    fieldRow.appendChild(input);
    fieldRow.appendChild(shuffle);

    label.htmlFor = fieldId;
    bodyEl.appendChild(label);
    bodyEl.appendChild(fieldRow);

    const btns = document.createElement("div");
    btns.className = "cb-actions cb-dialog-buttons";

    const logOn = document.createElement("button");
    logOn.className = "cb-dialog-btn primary";
    logOn.textContent = "Log On";
    const sync = () => {
      logOn.disabled = input.value.trim() === "";
    };
    input.addEventListener("input", sync);
    sync();

    shuffle.addEventListener("click", () => {
      input.value = autogenScreenName();
      sync();
      input.focus();
      input.select();
    });

    let off = null;
    let finished = false;
    let win = /** @type {any} */ (null);
    const finish = async (commit) => {
      if (finished) return;
      let name = "";
      if (commit) {
        name = input.value.trim();
        if (!name) return; // refuse an empty name without locking the dialog
      }
      finished = true;
      if (commit) await setScreenName(name);
      if (off) off();
      win?._modalTeardown?.(); // close the login modal
      if (ownCurtain) removeCurtain(c); // Log Off: lift its own curtain
      // boot: leave the curtain for runBootSession to lift
      resolve();
    };

    if (!required) {
      const cancel = document.createElement("button");
      cancel.className = "cb-dialog-btn";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => finish(false));
      btns.appendChild(cancel);
    }
    logOn.addEventListener("click", () => finish(true));
    btns.appendChild(logOn);

    // required boot login can't be dismissed except by logging on; Log Off can
    // cancel via Esc / backdrop / titlebar ×.
    mountPanel({
      title: "Log On to pc",
      bodyEl,
      btns,
      noClose: required,
      onDismiss: required ? null : () => finish(false),
    }).then((w) => {
      win = w;
      off = pushHandler("boot-login", (e) => {
        if (e.key === "Enter") {
          if (!logOn.disabled) finish(true);
          return true;
        }
        if (e.key === "Escape" && !required) {
          finish(false);
          return true;
        }
        return false;
      });
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    });
  });
}

function mobileWarningDismissed() {
  try {
    return localStorage.getItem(MOBILE_WARN_KEY) === "1";
  } catch {
    return false;
  }
}

// Retro "your display may be too small" notice. Single OK button plus an
// unchecked "Don't show this again" checkbox that persists suppression.
function showMobileWarning() {
  return new Promise((resolve) => {
    const bodyEl = document.createElement("div");
    bodyEl.className = "cb-dialog-body";

    const msg = document.createElement("p");
    msg.className = "boot-text";
    msg.textContent =
      "This system is optimized for a display of 800 × 600 or larger. " +
      "Your device may not meet the recommended resolution — some windows " +
      "may extend beyond the edges of the screen. Click OK to continue anyway.";
    bodyEl.appendChild(msg);

    const cbLabel = document.createElement("label");
    cbLabel.className = "boot-checkbox";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cbLabel.appendChild(cb);
    cbLabel.appendChild(document.createTextNode("Don't show this again"));
    bodyEl.appendChild(cbLabel);

    const btns = document.createElement("div");
    btns.className = "cb-actions cb-dialog-buttons";
    const ok = document.createElement("button");
    ok.className = "cb-dialog-btn primary";
    ok.textContent = "OK";
    btns.appendChild(ok);

    let off = null;
    let finished = false;
    let win = /** @type {any} */ (null);
    const finish = () => {
      if (finished) return;
      finished = true;
      if (cb.checked) {
        try {
          localStorage.setItem(MOBILE_WARN_KEY, "1");
        } catch {}
      }
      if (off) off();
      win?._modalTeardown?.();
      resolve();
    };
    ok.addEventListener("click", finish);

    mountPanel({ title: "Display Notice", bodyEl, btns, onDismiss: finish }).then((w) => {
      win = w;
      off = pushHandler("boot-mobile-warning", (e) => {
        if (e.key === "Enter" || e.key === "Escape") {
          finish();
          return true;
        }
        return false;
      });
      requestAnimationFrame(() => ok.focus());
    });
  });
}

// Boot sequence: mobile warning (if applicable) → first-run login (if no
// name yet) → lift the curtain to reveal the desktop.
export async function runBootSession() {
  const c = bootCurtain || mountBootCurtain();
  if (isMobile() && !mobileWarningDismissed()) {
    await showMobileWarning();
  }
  let id = null;
  try {
    id = await loadOrCreate();
  } catch (e) {
    console.error("boot-session: identity load failed; skipping login", e);
  }
  if (id && !id.screenName) {
    // Automation shortcut: `?user=<name>` seeds the screen name on boot and
    // skips the first-run Log On panel (used by the visual-regression
    // harness — see scripts/visual/). Only acts when the param is present
    // and a name is still needed.
    const bootUser = new URLSearchParams(location.search).get("user");
    if (bootUser && bootUser.trim()) {
      try {
        await setScreenName(bootUser.trim());
        id.screenName = bootUser.trim();
      } catch (e) {
        console.error("boot-session: ?user= seed failed", e);
      }
    }
  }
  if (id && !id.screenName) {
    await showLogin({ required: true, curtain: c });
  }
  removeCurtain(c);
  bootCurtain = null;
}
