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
import { loginChime, logoutChime } from "./system-sounds.js";
import { confirmDialog } from "./dialog.js";
import { lockScreen } from "./screensaver-orchestrator.js";

// Boot panels render their body (login form / warning) in the modal window's
// shadow root, so the body styling — cb-dialog.css (.cb-dialog-body / buttons)
// and boot-session.css (.boot-field / checkbox / shuffle) — is adopted there
// via `styles`. The curtain itself is light-DOM, styled globally.
const bootSheets = [
  importCss(import.meta.url, "../css/cb-dialog.css"),
  importCss(import.meta.url, "../css/boot-session.css"),
];

const MOBILE_WARN_KEY = "cb.boot.mobileWarningDismissed";
// Set by logOff() right before reloading. On the next boot, runBootSession
// forces the Log On panel (even though a screen name is already stored) and
// gates the whole system bring-up on it — so "Log Off" genuinely returns to a
// pristine, nothing-running login screen rather than a soft re-auth overlay.
const LOGGED_OUT_KEY = "cb.session.loggedOut";

let bootCurtain = null;

function isLoggedOut() {
  try {
    return sessionStorage.getItem(LOGGED_OUT_KEY) === "1";
  } catch {
    return false;
  }
}

function clearLoggedOut() {
  try {
    sessionStorage.removeItem(LOGGED_OUT_KEY);
  } catch {}
}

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
  // Log Off path: play the logoff chime the moment we put the curtain up,
  // BEFORE the relog panel paints. Boot path uses an existing curtain and
  // doesn't trigger logoff audio (nothing is being logged out of).
  if (ownCurtain) logoutChime();
  return new Promise((resolve) => {
    const bodyEl = document.createElement("div");
    bodyEl.className = "cb-dialog-body boot-login";

    // Branded banner — the period-correct "logon to <OS>" splash. A gradient
    // strip with the wordmark + tagline, echoing the Win2000 logon panel.
    const banner = document.createElement("div");
    banner.className = "boot-login-banner";
    const logo = document.createElement("div");
    logo.className = "boot-login-logo";
    logo.setAttribute("aria-hidden", "true");
    logo.textContent = "pc";
    const brand = document.createElement("div");
    brand.className = "boot-login-brand";
    const brandName = document.createElement("div");
    brandName.className = "boot-login-name";
    brandName.textContent = "Personal Computer";
    const brandSub = document.createElement("div");
    brandSub.className = "boot-login-sub";
    brandSub.textContent = "Built on Web Technology";
    brand.appendChild(brandName);
    brand.appendChild(brandSub);
    banner.appendChild(logo);
    banner.appendChild(brand);
    bodyEl.appendChild(banner);

    const form = document.createElement("div");
    form.className = "boot-login-form";

    const fieldId = "boot-login-name-" + Math.random().toString(36).slice(2, 8);
    const label = document.createElement("label");
    label.className = "boot-field-label";
    label.textContent = "User name:";
    label.htmlFor = fieldId;
    const input = document.createElement("input");
    input.id = fieldId;
    input.type = "text";
    input.className = "cb-input-flat boot-field";
    // Pre-populate: an existing screen name (a re-login after Log Off) is kept;
    // first-run boot seeds a random one. Either way the field is non-empty (so
    // Log On is enabled) and selected, so the user can accept or type over it.
    input.value = current()?.screenName || autogenScreenName();

    // Re-roll button: cycle through period-correct random screen names so the
    // user can shop for one by clicking instead of typing.
    const shuffle = document.createElement("button");
    shuffle.type = "button";
    shuffle.className = "cb-dialog-btn boot-shuffle";
    shuffle.setAttribute("aria-label", "Random name");
    shuffle.setAttribute("data-tooltip", "Random name");
    const shuffleIcon = document.createElement("span");
    shuffleIcon.className = "px-icon px-shuffle-hn";
    shuffle.appendChild(shuffleIcon);

    const fieldRow = document.createElement("div");
    fieldRow.className = "boot-field-row";
    fieldRow.appendChild(input);
    fieldRow.appendChild(shuffle);

    form.appendChild(label);
    form.appendChild(fieldRow);
    bodyEl.appendChild(form);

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
      if (commit) {
        await setScreenName(name);
        loginChime(); // fire-and-forget; plays as the panel closes / curtain lifts
      }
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

// Factory reset — wipe ALL local state (every IndexedDB database plus
// localStorage / sessionStorage) and reload to a pristine first-run boot.
// This drops the identity, every app's stored data, prefs, recents — the lot.
async function factoryReset() {
  try {
    if (typeof indexedDB.databases === "function") {
      const dbs = await indexedDB.databases();
      await Promise.all(
        dbs.map(
          (d) =>
            d.name &&
            new Promise((res) => {
              const r = indexedDB.deleteDatabase(d.name);
              r.onsuccess = r.onerror = r.onblocked = () => res();
            }),
        ),
      );
    }
  } catch (e) {
    console.error("factoryReset: IndexedDB wipe failed", e);
  }
  try {
    localStorage.clear();
  } catch {}
  try {
    sessionStorage.clear();
  } catch {}
  location.reload();
}

// "Log Off pc" dialog — the Win2000-style shut-down panel. A dropdown of
// system actions (Log Off, Lock, Factory Reset) with a one-line description,
// plus OK / Cancel. Routed from the Start menu's "Log Off…" item. Lives here
// as system chrome alongside the login/boot panels it hands off to.
export function showLogOffDialog() {
  const ACTIONS = {
    logoff: {
      label: "Log off",
      desc: "End this session and return to the Log On screen.",
      run: () => logOff(),
    },
    lock: {
      label: "Lock",
      desc: "Lock the screen — your session stays open.",
      run: () => lockScreen(),
    },
    reset: {
      label: "Factory reset…",
      desc: "Erase all data and restore this system to first-run defaults.",
      run: async () => {
        const ok = await confirmDialog(
          "This permanently erases your identity and ALL local data — every " +
            "document, app setting, and saved file. This cannot be undone.\n\n" +
            "Reset to factory defaults?",
          { title: "Factory Reset", okLabel: "Erase Everything" },
        );
        if (ok) await factoryReset();
      },
    },
  };

  const c = makeCurtain();
  logoutChime();

  return new Promise((resolve) => {
    const bodyEl = document.createElement("div");
    bodyEl.className = "cb-dialog-body";

    const msg = document.createElement("p");
    msg.className = "boot-text";
    msg.textContent = "What do you want the computer to do?";
    bodyEl.appendChild(msg);

    const select = document.createElement("cb-select");
    /** @type {any} */ (select).options = Object.entries(ACTIONS).map(([value, a]) => ({
      value,
      label: a.label,
    }));
    select.className = "boot-logoff-select";
    bodyEl.appendChild(select);

    const desc = document.createElement("p");
    desc.className = "boot-text boot-logoff-desc";
    bodyEl.appendChild(desc);

    let choice = "logoff";
    const syncDesc = () => {
      desc.textContent = ACTIONS[choice].desc;
    };
    /** @type {any} */ (select).value = choice;
    syncDesc();
    select.addEventListener("change", (e) => {
      choice = /** @type {any} */ (e).detail?.value ?? choice;
      syncDesc();
    });

    const btns = document.createElement("div");
    btns.className = "cb-actions cb-dialog-buttons";
    const cancel = document.createElement("button");
    cancel.className = "cb-dialog-btn";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.className = "cb-dialog-btn primary";
    ok.textContent = "OK";
    btns.appendChild(cancel);
    btns.appendChild(ok);

    let off = null;
    let finished = false;
    let win = /** @type {any} */ (null);
    const close = () => {
      if (off) off();
      win?._modalTeardown?.();
      removeCurtain(c);
    };
    const finish = async (commit) => {
      if (finished) return;
      finished = true;
      const action = ACTIONS[choice];
      // Tear the panel + curtain down before running the action: each action
      // mounts its own UI (relog curtain, lock, reset reload) on a clean stage.
      close();
      resolve();
      if (commit) await action.run();
    };
    cancel.addEventListener("click", () => finish(false));
    ok.addEventListener("click", () => finish(true));

    mountPanel({ title: "Log Off pc", bodyEl, btns, onDismiss: () => finish(false) }).then((w) => {
      win = w;
      off = pushHandler("boot-logoff", (e) => {
        if (e.key === "Enter") {
          finish(true);
          return true;
        }
        if (e.key === "Escape") {
          finish(false);
          return true;
        }
        return false;
      });
      requestAnimationFrame(() => ok.focus());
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

// Boot sequence: mobile warning (if applicable) → login (first-run, or a
// forced re-login after Log Off). Resolves once the user is logged in, leaving
// the boot curtain UP — main.js then brings the system up behind it and calls
// revealDesktop() to lift it. Gating the system bring-up on this is what makes
// first boot / post-logout truly start with nothing else running.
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
  // Show Log On when there's no name yet (first run) OR when the previous
  // session logged off (the flag survives the reload in sessionStorage).
  if (id && (!id.screenName || isLoggedOut())) {
    await showLogin({ required: true, curtain: c });
  }
  clearLoggedOut();
}

// Lift the boot curtain to reveal the now-fully-built desktop. Called by
// main.js after the system is brought up post-login.
export function revealDesktop() {
  if (bootCurtain) {
    removeCurtain(bootCurtain);
    bootCurtain = null;
  }
}

// Log off: end the session and return to the Log On screen with NOTHING
// running. Two layers of teardown:
//   1. Quit every running app first, so each gets its onQuit() flush (IDBFS
//      sync, audio stop, document-draft save) and the registry sweeps its
//      windows / tray icons / timers / listeners. killApp is forceful — no
//      unsaved-changes prompt — so logoff can't stall on a dialog (user data
//      is persisted continuously, not only at quit).
//   2. A full reload, the honest final teardown — a fresh page has no live
//      apps, sockets, timers, or RAF loops left at all. The LOGGED_OUT flag
//      then makes the next boot stop at the Log On panel.
// The curtain + delay lets onQuit's async flushes (and the chime) run a beat
// before the reload cuts them.
async function logOff() {
  try {
    sessionStorage.setItem(LOGGED_OUT_KEY, "1");
  } catch {}
  makeCurtain();
  logoutChime();
  try {
    const reg = await import("./app-registry.js");
    for (const proc of reg.listRunningProcesses()) {
      try {
        reg.killApp(proc.id);
      } catch (e) {
        console.error("logOff: killApp threw", proc.id, e);
      }
    }
  } catch (e) {
    console.error("logOff: quit-all failed", e);
  }
  setTimeout(() => location.reload(), 450);
}
