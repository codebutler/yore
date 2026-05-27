// Boot session: the full-screen curtain shown during boot, plus the
// mobile-resolution warning and the Win2000-style login panel rendered
// on it. The curtain covers (and disables) the desktop until the user
// proceeds. This is system chrome, not an app — module-level state for
// the live curtain is intentional (the no-module-state rule is for apps).

import { isMobile } from "./mobile.js";
import { loadOrCreate, setScreenName, current } from "./identity.js";
import { pushHandler } from "./keyboard.js";
import { autogenScreenName } from "./screen-names.js";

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

// Build an empty Win2000-style panel (titlebar + body + actions row) on
// the given curtain. Returns the parts the caller fills in.
function buildPanel(curtain, title) {
  const panel = document.createElement("div");
  panel.className = "boot-panel";

  const tb = document.createElement("div");
  tb.className = "boot-panel-titlebar";
  const t = document.createElement("span");
  t.className = "cb-title";
  t.textContent = title;
  tb.appendChild(t);
  panel.appendChild(tb);

  const body = document.createElement("div");
  body.className = "boot-panel-body";
  panel.appendChild(body);

  const actions = document.createElement("div");
  actions.className = "cb-actions boot-panel-actions";
  panel.appendChild(actions);

  curtain.appendChild(panel);
  return { panel, body, actions };
}

// Win2000-style logon. required:true (boot) → no Cancel; field pre-filled
// with a randomly generated screen name (classic chat-client style) so the
// user can accept it or type over it. required:false (Log Off) → Cancel
// button; field pre-filled with the current name. The field is always
// pre-populated and selected. When called without a curtain (Log Off),
// creates and tears down its own curtain.
export function showLogin({ required = true, curtain = null } = {}) {
  const ownCurtain = !curtain;
  const c = curtain || makeCurtain();
  return new Promise((resolve) => {
    const { panel, body, actions } = buildPanel(c, "Log On to pc");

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

    // Re-roll button: cycle through period-correct random screen names so
    // the user can shop for one by clicking instead of typing.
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

    body.appendChild(label);
    body.appendChild(fieldRow);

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
      if (ownCurtain) removeCurtain(c);
      else panel.remove(); // boot: leave the curtain for runBootSession to lift
      resolve();
    };

    if (!required) {
      const cancel = document.createElement("button");
      cancel.className = "cb-dialog-btn";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => finish(false));
      actions.appendChild(cancel);
    }
    logOn.addEventListener("click", () => finish(true));
    actions.appendChild(logOn);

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

    setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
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
function showMobileWarning(curtain) {
  return new Promise((resolve) => {
    const { panel, body, actions } = buildPanel(curtain, "Display Notice");

    const msg = document.createElement("p");
    msg.className = "boot-text";
    msg.textContent =
      "This system is optimized for a display of 800 × 600 or larger. " +
      "Your device may not meet the recommended resolution — some windows " +
      "may extend beyond the edges of the screen. Click OK to continue anyway.";
    body.appendChild(msg);

    const cbLabel = document.createElement("label");
    cbLabel.className = "boot-checkbox";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cbLabel.appendChild(cb);
    cbLabel.appendChild(document.createTextNode("Don't show this again"));
    body.appendChild(cbLabel);

    const ok = document.createElement("button");
    ok.className = "cb-dialog-btn primary";
    ok.textContent = "OK";

    let off = null;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (cb.checked) {
        try {
          localStorage.setItem(MOBILE_WARN_KEY, "1");
        } catch {}
      }
      if (off) off();
      panel.remove();
      resolve();
    };
    ok.addEventListener("click", finish);
    actions.appendChild(ok);

    off = pushHandler("boot-mobile-warning", (e) => {
      if (e.key === "Enter" || e.key === "Escape") {
        finish();
        return true;
      }
      return false;
    });

    setTimeout(() => ok.focus(), 0);
  });
}

// Boot sequence: mobile warning (if applicable) → first-run login (if no
// name yet) → lift the curtain to reveal the desktop.
export async function runBootSession() {
  const c = bootCurtain || mountBootCurtain();
  if (isMobile() && !mobileWarningDismissed()) {
    await showMobileWarning(c);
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
