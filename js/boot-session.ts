// Boot session: the full-screen curtain shown during boot, plus the
// mobile-resolution warning and the Win2000-style login panel rendered on it.
// The curtain covers (and disables) the desktop until the user proceeds.
//
// The login + warning panels are mountWindow MODAL windows (hosted in the
// toolkit modal host — js/window-manager/dialog-host.js's `hostModal`, a
// plain fixed-position div reimplementing backdrop/focus-trap/Esc; there is
// no native <dialog> anywhere in the codebase — epic #420 dialogs PR2)
// rendered on top of the opaque curtain — so boot/login uses the same modal
// primitive as the rest of the OS instead of hand-rolling panel chrome. The
// curtain itself stays bespoke: it's mounted synchronously at the very top of
// bootstrap (before anything is built) and is opaque, which the modal's dim
// backdrop doesn't replace. This is system chrome, not an app — module-level
// state for the live curtain is intentional (the no-module-state rule is for
// apps).

import { isMobile } from "./mobile.ts";
import { loadOrCreate, setScreenName, current } from "./identity.ts";
import { pushHandler } from "./keyboard.ts";

// js/keyboard.ts's pushHandler handler type is mid-conversion (a call-site
// union) — retype to the real contract: (e) => true consumes the key.
const pushKeyHandler = pushHandler as unknown as (
  name: string,
  handler: (e: { key: string }) => boolean,
) => () => void;
import { autogenScreenName } from "./screen-names.ts";
import { mountWindow } from "./app-mount.ts";
import { importCss } from "./css-import.ts";
import { loginChime, logoutChime } from "./system-sounds.ts";
import { confirmDialog } from "./dialog.ts";
import { lockScreen } from "./screensaver-orchestrator.ts";
import { tooltip } from "./tooltip.ts";

// Boot panels render their body (login form / warning) as sdk/gui toolkit
// widgets (see loadToolkit() below) — every visual property is a fluent
// call, so this module no longer depends on css/yore-dialog.css's
// `.yore-dialog-body`/`.yore-dialog-buttons`/`.yore-dialog-btn` rules to render
// correctly (same discipline as js/dialog.js's PR1 conversion). The curtain
// itself stays light-DOM, styled globally by boot-session.css; the login
// panel's own decorative bits (banner, field row, shuffle button) that
// aren't covered by a toolkit widget default are composed inline below —
// boot-session.css keeps only the curtain + a couple of decorative color
// rules the toolkit has no fluent method for (gradients).
const bootSheets = [importCss(import.meta.url, "../css/boot-session.css")];

// boot-session.js sits in main.js's static boot graph (main.js imports it
// directly, well before the service worker claims the page), so a static
// top-level `sdk/gui/toolkit.ts` import would break the very first,
// pre-service-worker page load (raw .ts can't be parsed yet — see CLAUDE.md's
// TypeScript section). Every panel here mounts only after `runBootSession()`
// is called from main.js post-swControlled, so a memoized dynamic import is
// safe — identical dodge to js/dialog.js's `loadToolkit()`.
type Toolkit = typeof import("../sdk/gui/toolkit.ts");
let toolkitPromise: Promise<Toolkit> | null = null;
function loadToolkit() {
  return (toolkitPromise ??= import("../sdk/gui/toolkit.ts"));
}

const MOBILE_WARN_KEY = "yore.boot.mobileWarningDismissed";
// Set by logOff() right before reloading. On the next boot, runBootSession
// forces the Log On panel (even though a screen name is already stored) and
// gates the whole system bring-up on it — so "Log Off" genuinely returns to a
// pristine, nothing-running login screen rather than a soft re-auth overlay.
const LOGGED_OUT_KEY = "yore.session.loggedOut";

let bootCurtain: HTMLDivElement | null = null;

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

function removeCurtain(c: HTMLDivElement) {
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
// on top of the opaque curtain. `bodyEl` + `btns` are the raw elements of the
// built widget tree (`.el` off a Box); the returned window's teardown is on
// win._modalTeardown. Dismiss hooks (Esc/backdrop/×) route to onDismiss unless
// null (a required panel can't be dismissed except by its own action). noClose
// hides the titlebar × button.
function mountPanel({
  title,
  bodyEl,
  btns,
  noClose = false,
  onDismiss = null,
}: {
  title: string;
  bodyEl: HTMLElement;
  btns: HTMLElement;
  noClose?: boolean;
  onDismiss?: (() => unknown) | null;
}) {
  return mountWindow({
    app: "boot",
    title,
    classNames: "yore-dialog",
    modal: true,
    noMinimize: true,
    noMaximize: true,
    noResize: true,
    noTaskButton: true,
    noActivate: true,
    noClose,
    // This body is built entirely from sdk/gui toolkit widgets (Button etc.),
    // so it needs the SAME base-sheet layering a toolkit window gets from
    // js/gui-app.ts's toolkitApp — without it, base-sheet.js's plain
    // (unlayered) `button`/`button:hover`/`button:active` rules always
    // outrank a toolkit widget's compiled pseudo-state class (issue #107;
    // see js/dialog.js's identical `layeredBase: true` comment for the full
    // rationale — this module predates the toolkit window lifecycle too and
    // mounts directly via mountWindow, so opting in here is the same fix).
    layeredBase: true,
    styles: bootSheets,
    body: [bodyEl, btns],
  }).then((win) => {
    /** @type {any} */ (win)._onDialogDismiss = onDismiss || (() => {});
    /** @type {any} */ (win)._closeAction = onDismiss || (() => {});
    return win;
  });
}

// Reproduces css/yore-dialog.css's `.yore-dialog-body` exactly (16/16/18 padding,
// 17px, line-height 1.3, pre-wrap) — the shared body-box recipe every panel
// below starts from, mirroring js/dialog.js's `bodyBox`.
function dialogBodyBox(Box: Toolkit["Box"]) {
  return new Box().padX(16).padT(16).padB(18).size(17).lineHeight(1.3).preWrap();
}

// Reproduces `.yore-actions.yore-dialog-buttons` exactly (end-aligned flex row,
// 8px gap, 0/12/12 padding) — the shared button-row recipe, mirroring
// js/dialog.js's `btnsBox`.
function dialogButtonsBox(Box: Toolkit["Box"]) {
  return new Box().flexRow().justify("end").flexNone().gap(8).padX(12).padB(12);
}

// Win2000-style logon. required:true (boot) → no Cancel, no titlebar ×, Esc
// inert; field pre-filled with a randomly generated screen name (classic
// chat-client style) so the user can accept it or type over it. required:false
// (Log Off) → Cancel button + dismissable; field pre-filled with the current
// name. The field is always pre-populated and selected. When called without a
// curtain (Log Off), creates and tears down its own curtain.
export function showLogin({
  required = true,
  curtain = null,
}: { required?: boolean; curtain?: HTMLDivElement | null } = {}) {
  const ownCurtain = !curtain;
  const c = curtain || makeCurtain();
  // Log Off path: play the logoff chime the moment we put the curtain up,
  // BEFORE the relog panel paints. Boot path uses an existing curtain and
  // doesn't trigger logoff audio (nothing is being logged out of).
  if (ownCurtain) logoutChime();
  return new Promise<void>((resolve) => {
    loadToolkit().then((tk) => {
      const { Box, FieldLabel, Input, Button, Icon, Span, accent, signal } = tk;

      // Win2000 logon proportions: edge-to-edge white banner, then a padded
      // form with the label sitting LEFT of the field (not stacked above it).
      // Body padding is zero so the banner bleeds to the window chrome; the
      // form / button row re-introduce their own insets below.
      const bodyBox = dialogBodyBox(Box).cls("boot-login").minW(420).padX(0).padT(0).padB(0);

      // White branded banner — the period-correct Win2000 "logon to <OS>"
      // splash: logo tile + product name + tagline on the left, small brand
      // mark on the right (where the Microsoft logo sat). Background is a
      // hard white (#fff) regardless of theme — Win2000's banner was always
      // white, and the light strip against the window body is the tell that
      // this is a logon panel. Text on that white strip is hardcoded to the
      // light-theme ink (not `fg()`, which flips pale under dark tokens and
      // would vanish on white). .boot-login-banner stays in boot-session.css
      // solely for the white fill (no fluent helper that wouldn't also flip
      // under dark tokens).
      const BANNER_INK = "rgb(40 60 120)";
      const logo = new Box()
        .cls("boot-login-logo")
        .attr("aria-hidden", "true")
        .flexRow()
        .items("center")
        .justify("center")
        .w(48)
        .h(48)
        .flexNone()
        .border(accent(0.85))
        .bg(accent(0.75))
        .color("#fff")
        .size(28)
        .lineHeight(1)
        .letterSpacing(0.02)
        .bindStyle("text-shadow", signal("1px 1px 0 rgb(0 0 0 / 0.35)"))
        .text("Yore");
      const brandName = new Box()
        .size(22)
        .lineHeight(1.15)
        .weight(700)
        .color(BANNER_INK)
        .text("YoreOS");
      const brandSub = new Box()
        .size(13)
        .mT(2)
        .color("rgb(40 60 120 / 0.65)")
        .text("Built on Web Technology");
      const brand = new Box().child(brandName).child(brandSub);
      const brandLeft = new Box()
        .flexRow()
        .items("center")
        .gap(14)
        .grow()
        .minW(0)
        .child(logo)
        .child(brand);
      // Small top-right brand mark — Win2000 put the Microsoft logo here.
      const brandMark = new Span("Yore")
        .size(13)
        .color("rgb(40 60 120 / 0.5)")
        .flexNone()
        .attr("aria-hidden", "true");
      const banner = new Box()
        .cls("boot-login-banner")
        .flexRow()
        .items("center")
        .justify("between")
        .gap(12)
        .padX(16)
        .padY(14)
        .borderBottom("rgb(40 70 140 / 0.55)")
        .child(brandLeft)
        .child(brandMark);
      bodyBox.child(banner);

      const fieldId = "boot-login-name-" + Math.random().toString(36).slice(2, 8);
      // Win2000 puts "User name:" to the LEFT of the field on one row.
      const label = new FieldLabel("User name:")
        .attr("for", fieldId)
        .size(16)
        .flexNone()
        .whiteSpace("nowrap")
        .w(96);
      // Bare Input + the `yore-input-flat` face (js/dialog.js's promptDialog
      // uses the identical recipe): the base sheet's `input[type="text"]`
      // rule wins over `.yore-input-flat`'s own resting declarations (lower
      // specificity — "port what painted", not "fix"), so only the hover/
      // focus refinements actually paint.
      const input = new Input({ bare: true })
        .cls("yore-input-flat")
        .attr("id", fieldId)
        .grow()
        .minW(0);
      // Pre-populate: an existing screen name (a re-login after Log Off) is
      // kept; first-run boot seeds a random one. Either way the field is
      // non-empty (so Log On is enabled) and selected, so the user can accept
      // or type over it.
      input.value(current()?.screenName || autogenScreenName());

      // Re-roll button: cycle through period-correct random screen names so
      // the user can shop for one by clicking instead of typing.
      const shuffle = new Button()
        .dialog()
        .cls("boot-shuffle")
        .attr("type", "button")
        .attr("aria-label", "Random name")
        .minW(0)
        .padX(9)
        .size(18)
        .flexNone()
        .flexRow()
        .items("center")
        .justify("center")
        .child(new Icon("shuffle-hn"));
      tooltip(shuffle.el, "Random name");

      const fieldRow = new Box()
        .flexRow()
        .gap(8)
        .items("center")
        .child(label)
        .child(input)
        .child(shuffle);

      const form = new Box().padX(20).padT(18).padB(8).child(fieldRow);
      bodyBox.child(form);

      // Win2000 centers the action buttons under the form (OK / Cancel /
      // Shutdown… / Options <<). We only have OK (+ Cancel on re-login), but
      // keep that centered row so the panel reads as the same layout.
      const btnsBox = new Box()
        .flexRow()
        .justify("center")
        .flexNone()
        .gap(8)
        .padX(12)
        .padT(4)
        .padB(14);

      const logOn = new Button("OK").dialog({ primary: true });
      const sync = () => {
        logOn.disabled(input.getValue().trim() === "");
      };
      input.onInput(sync);
      sync();

      shuffle.onClick(() => {
        input.value(autogenScreenName());
        sync();
        input.selectAll();
      });

      let off: (() => void) | null = null;
      let finished = false;
      let win: { _modalTeardown?: () => void } | null = null;
      const disposeContent = () => {
        bodyBox.dispose();
        btnsBox.dispose();
      };
      const finish = async (commit: boolean) => {
        if (finished) return;
        let name = "";
        if (commit) {
          name = input.getValue().trim();
          if (!name) return; // refuse an empty name without locking the dialog
        }
        finished = true;
        if (commit) {
          await setScreenName(name);
          loginChime(); // fire-and-forget; plays as the panel closes / curtain lifts
        }
        if (off) off();
        disposeContent();
        win?._modalTeardown?.(); // close the login modal
        if (ownCurtain) removeCurtain(c); // Log Off: lift its own curtain
        // boot: leave the curtain for runBootSession to lift
        resolve();
      };

      if (!required) {
        const cancel = new Button("Cancel").dialog();
        cancel.onClick(() => finish(false));
        btnsBox.child(cancel);
      }
      logOn.onClick(() => finish(true));
      btnsBox.child(logOn);

      // required boot login can't be dismissed except by logging on; Log Off
      // can cancel via Esc / backdrop / titlebar ×.
      mountPanel({
        title: "Log On to Yore",
        bodyEl: bodyBox.el,
        btns: btnsBox.el,
        noClose: required,
        onDismiss: required ? null : () => finish(false),
      }).then((w) => {
        win = w;
        off = pushKeyHandler("boot-login", (e: { key: string }) => {
          if (e.key === "Enter") {
            if (!(logOn.el as HTMLButtonElement).disabled) finish(true);
            return true;
          }
          if (e.key === "Escape" && !required) {
            finish(false);
            return true;
          }
          return false;
        });
        requestAnimationFrame(() => {
          input.selectAll();
        });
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
        dbs.map((d) => {
          const name = d.name;
          return (
            name &&
            new Promise<void>((res) => {
              const r = indexedDB.deleteDatabase(name);
              r.onsuccess = r.onerror = r.onblocked = () => res();
            })
          );
        }),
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

  return new Promise<void>((resolve) => {
    loadToolkit().then((tk) => {
      const { Box, Para, Select, Button, fg, signal } = tk;

      const bodyBox = dialogBodyBox(Box);

      bodyBox.child(new Para("What do you want the computer to do?").m(0).mB(12));

      const select = new Select(
        Object.entries(ACTIONS).map(([value, a]) => ({ value, label: a.label })),
      )
        .cls("boot-logoff-select")
        .w("100%")
        .boxBorder()
        .mB(10);
      select.value("logoff");
      bodyBox.child(select);

      const desc = new Para().m(0).bindStyle("min-height", signal("2.4em")).size(15).color(fg(0.7));
      bodyBox.child(desc);

      const syncDesc = () => {
        desc.text(ACTIONS[select.getValue() as keyof typeof ACTIONS].desc);
      };
      syncDesc();
      select.onChange(syncDesc);

      const btnsBox = dialogButtonsBox(Box);
      const cancel = new Button("Cancel").dialog();
      const ok = new Button("OK").dialog({ primary: true });
      btnsBox.child(cancel).child(ok);

      let off: (() => void) | null = null;
      let finished = false;
      let win: { _modalTeardown?: () => void } | null = null;
      const close = () => {
        if (off) off();
        bodyBox.dispose();
        btnsBox.dispose();
        win?._modalTeardown?.();
        removeCurtain(c);
      };
      const finish = async (commit: boolean) => {
        if (finished) return;
        finished = true;
        const action = ACTIONS[select.getValue() as keyof typeof ACTIONS];
        // Tear the panel + curtain down before running the action: each action
        // mounts its own UI (relog curtain, lock, reset reload) on a clean stage.
        close();
        resolve();
        if (commit) await action.run();
      };
      cancel.onClick(() => finish(false));
      ok.onClick(() => finish(true));

      mountPanel({
        title: "Log Off Yore",
        bodyEl: bodyBox.el,
        btns: btnsBox.el,
        onDismiss: () => finish(false),
      }).then((w) => {
        win = w;
        off = pushKeyHandler("boot-logoff", (e: { key: string }) => {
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
        requestAnimationFrame(() => ok.el.focus());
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
  return new Promise<void>((resolve) => {
    loadToolkit().then((tk) => {
      const { Box, Para, Checkbox, Button } = tk;

      const bodyBox = dialogBodyBox(Box);

      bodyBox.child(
        new Para(
          "This system is optimized for a display of 800 × 600 or larger. " +
            "Your device may not meet the recommended resolution — some windows " +
            "may extend beyond the edges of the screen. Click OK to continue anyway.",
        )
          .m(0)
          .mB(12),
      );

      // Reproduces `.boot-checkbox` exactly (flex row, 6px gap, 16px text).
      const cb = new Checkbox("Don't show this again").cls("boot-checkbox").size(16);
      bodyBox.child(cb);

      const btnsBox = dialogButtonsBox(Box);
      const ok = new Button("OK").dialog({ primary: true });
      btnsBox.child(ok);

      let off: (() => void) | null = null;
      let finished = false;
      let win: { _modalTeardown?: () => void } | null = null;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (cb.isChecked()) {
          try {
            localStorage.setItem(MOBILE_WARN_KEY, "1");
          } catch {}
        }
        if (off) off();
        bodyBox.dispose();
        btnsBox.dispose();
        win?._modalTeardown?.();
        resolve();
      };
      ok.onClick(finish);

      mountPanel({
        title: "Display Notice",
        bodyEl: bodyBox.el,
        btns: btnsBox.el,
        onDismiss: finish,
      }).then((w) => {
        win = w;
        off = pushKeyHandler("boot-mobile-warning", (e: { key: string }) => {
          if (e.key === "Enter" || e.key === "Escape") {
            finish();
            return true;
          }
          return false;
        });
        requestAnimationFrame(() => ok.el.focus());
      });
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
    const reg = await import("./app-registry.ts");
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
