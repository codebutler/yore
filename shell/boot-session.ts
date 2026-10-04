// Boot session: the full-screen curtain shown during boot, plus the
// mobile-resolution warning and the Win2000-style login panel rendered on it.
// The curtain covers (and disables) the desktop until the user proceeds.
//
// The login + warning panels are mountWindow MODAL windows (hosted in the
// toolkit modal host — the platform renderer's `hostModal`, a
// plain fixed-position div reimplementing backdrop/focus-trap/Esc; there is
// no native <dialog> anywhere in the codebase — epic #420 dialogs PR2)
// rendered on top of the opaque curtain — so boot/login uses the same modal
// primitive as the rest of the OS instead of hand-rolling panel chrome. The
// curtain itself stays bespoke: it's mounted synchronously at the very top of
// bootstrap (before anything is built) and is opaque, which the modal's dim
// backdrop doesn't replace. This is system chrome, not an app — module-level
// state for the live curtain is intentional (the no-module-state rule is for
// apps).

import { isMobile } from "../sdk/system/environment/internal/mobile.ts";
import { setScreenName } from "../sdk/system/identity.ts";
import { loadOrCreate, current } from "../sdk/system/identity/internal/keys.ts";
import { pushHandler } from "../sdk/system/keyboard.ts";

import { autogenScreenName } from "../sdk/system/identity/internal/screen-names.ts";
import { mountWindow } from "../sdk/system/windows/mount.ts";
import { loginChime, logoutChime } from "../sdk/system/audio/internal/system-sounds.ts";
import { confirmDialog } from "../sdk/system/dialog.ts";
import { lockScreen } from "../sdk/system/screensaver.ts";
import type * as ToolkitModule from "../sdk/gui/toolkit.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../sdk/gui/widget-kernel.ts";
import { semanticWindowHandle } from "../sdk/system/windows/internal/semantic-window.ts";
import {
  dismissBootCurtain,
  mountBootCurtain as mountBootCurtainSurface,
  mountEnteringBootCurtain,
  setBootCurtainReadout,
  type BootCurtain,
} from "../sdk/platform/renderer/dom/boot-curtain.ts";
import { bootFloorRemaining, phaseFraction, phaseLabel, type BootPhaseId } from "./boot-readout.ts";
import { cyberFx } from "../sdk/system/appearance/internal/window-effects.ts";
import { prefersReducedMotion } from "../sdk/platform/preferences.ts";
import {
  readLocalStorage,
  readSessionStorage,
  removeSessionStorage,
  resetBrowserStorage,
  writeLocalStorage,
  writeSessionStorage,
} from "../sdk/platform/storage.ts";
import { isAutomatedBrowser, reloadPage } from "../sdk/platform/lifecycle.ts";
import { scheduleFrame } from "../sdk/platform/scheduling.ts";

// Boot panels render their body (login form / warning) as sdk/gui toolkit
// widgets (see loadToolkit() below) — every visual property is a fluent
// call, so this module no longer depends on sdk/platform/renderer/dom/styles/yore-dialog.css's
// `.yore-dialog-body`/`.yore-dialog-buttons`/`.yore-dialog-btn` rules to render
// correctly (same discipline as sdk/system/dialog.js's PR1 conversion). The curtain
// itself stays light-DOM, styled globally by boot-session.css; the login
// panel's own decorative bits are composed inline below. boot-session.css
// now styles only the light-DOM curtain.

// Panels share one memoized toolkit import, resolved when the boot session is
// actually rendered.
type Toolkit = typeof ToolkitModule;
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

let bootCurtain: BootCurtain | null = null;
// Cyber FX loading readout on the boot curtain. The legibility floor's clock
// starts at the first reportBootPhase (startSession), not at curtain mount:
// on first boot the curtain waits behind the Log On panel, and that wait must
// not count toward the floor.
let readoutActive = false;
let readoutShownAt: number | null = null;

function isLoggedOut() {
  return readSessionStorage(LOGGED_OUT_KEY) === "1";
}

function clearLoggedOut() {
  removeSessionStorage(LOGGED_OUT_KEY);
}

// Synchronously mount the opaque boot curtain. Called at the very top of
// the bootstrap so the desktop builds behind it with no flash.
export function mountBootCurtain() {
  bootCurtain = mountBootCurtainSurface();
  if (cyberFx()) {
    readoutActive = true;
    setBootCurtainReadout(bootCurtain, { label: "STANDING BY", fraction: 0 });
  }
  return bootCurtain;
}

// Advance the boot readout to a startSession phase. No-op unless the readout
// is up (Cyber FX on at boot).
export function reportBootPhase(id: BootPhaseId): void {
  if (!bootCurtain || !readoutActive) return;
  readoutShownAt ??= performance.now();
  setBootCurtainReadout(bootCurtain, { label: phaseLabel(id), fraction: phaseFraction(id) });
}

function makeCurtain() {
  return mountEnteringBootCurtain();
}

// Mount a boot panel as a modal window (shared chrome + native-dialog backdrop)
// on top of the opaque curtain. `body` + `buttons` are mounted Widgets; the
// returned window's teardown is on
// the handle's modal policy state. Dismiss hooks (Esc/backdrop/×) route to onDismiss unless
// null (a required panel can't be dismissed except by its own action). noClose
// hides the titlebar × button.
function mountPanel({
  title,
  body,
  buttons,
  noClose = false,
  onDismiss = null,
}: {
  title: string;
  body: WidgetNode;
  buttons: WidgetNode;
  noClose?: boolean;
  onDismiss?: (() => unknown) | null;
}) {
  return mountWindow({
    app: "boot",
    title,
    dialog: "alert",
    modal: true,
    noMinimize: true,
    noMaximize: true,
    noResize: true,
    noTaskButton: true,
    noActivate: true,
    noClose,
    // The DOM renderer supplies the universal layered base for this toolkit body.
    body: [body, buttons],
  }).then((win) => {
    const frame = semanticWindowHandle(win);
    if (!frame) throw new Error("boot panel has no native host peer");
    frame.setDialogDismissAction(onDismiss || (() => {}));
    frame.setCloseAction(onDismiss || (() => {}));
    return win;
  });
}

// Reproduces sdk/platform/renderer/dom/styles/yore-dialog.css's `.yore-dialog-body` exactly (16/16/18 padding,
// 17px, line-height 1.3, pre-wrap) — the shared body-box recipe every panel
// below starts from, mirroring sdk/system/dialog.js's `bodyBox`.
function dialogBodyBox(Box: Toolkit["Box"]) {
  return new Box().padX(16).padT(16).padB(18).size(17).lineHeight(1.3).preWrap();
}

// Reproduces `.yore-actions.yore-dialog-buttons` exactly (end-aligned flex row,
// 8px gap, 0/12/12 padding) — the shared button-row recipe, mirroring
// sdk/system/dialog.js's `btnsBox`.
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
}: { required?: boolean; curtain?: BootCurtain | null } = {}) {
  const ownCurtain = !curtain;
  const c = curtain || makeCurtain();
  // Log Off path: play the logoff chime the moment we put the curtain up,
  // BEFORE the relog panel paints. Boot path uses an existing curtain and
  // doesn't trigger logoff audio (nothing is being logged out of).
  if (ownCurtain) logoutChime();
  return new Promise<void>((resolve) => {
    loadToolkit().then((tk) => {
      const {
        Box,
        Label,
        Input,
        Button,
        Icon,
        accentColor: accent,
        rgbColor: rgb,
        transparentColor: transparent,
        px,
      } = tk;

      // Win2000 logon proportions: edge-to-edge branded banner, then a padded
      // form with the label sitting LEFT of the field (not stacked above it).
      // Body padding is zero so the banner bleeds to the window chrome; the
      // form / button row re-introduce their own insets below.
      const bodyBox = dialogBodyBox(Box).minW(420).padX(0).padT(0).padB(0);

      // Shared horizontal inset for the form + button row, so the OK button
      // can sit under the username field (label width + gap, then the field).
      const FORM_PAD_X = 20;
      const LABEL_W = 96;
      const FIELD_GAP = 8;

      // Branded banner — accent gradient strip with the computer glyph,
      // wordmark, and tagline.
      const logo = new Icon("computer")
        .ariaHidden()
        .w(48)
        .h(48)
        .flexNone()
        .color(rgb(255, 255, 255));
      const brandName = new Box().size(22).lineHeight(1.15).weight(700).text("YoreOS");
      const brandSub = new Box().size(13).mT(2).opacity(0.85).text("SloperatingSystem");
      const brand = new Box()
        .color(rgb(255, 255, 255))
        .textShadow(rgb(0, 0, 0, 0.35), 1, 1)
        .child(brandName)
        .child(brandSub);
      const bannerContent = new Box()
        .relative()
        .z(1)
        .flexRow()
        .items("center")
        .gap(14)
        .child(logo)
        .child(brand);
      const bannerTexture = new Box()
        .absolute()
        .inset()
        .noPointer()
        .repeatingLinearGradient(0, [
          { color: transparent(), position: px(0) },
          { color: transparent(), position: px(1) },
          { color: rgb(255, 255, 255, 0.04), position: px(1) },
          { color: rgb(255, 255, 255, 0.04), position: px(2) },
        ]);
      const banner = new Box()
        .relative()
        .linearGradient(135, [
          { color: accent(0.85), position: 0 },
          { color: accent(0.35), position: 100 },
        ])
        .flexRow()
        .items("center")
        .padX(16)
        .padY(14)
        .border(accent(0.45))
        .children([bannerTexture, bannerContent]);
      bodyBox.child(banner);

      // Win2000 puts "User name:" to the LEFT of the field on one row.
      const label = new Label().text("User name:").size(16).flexNone().nowrap().w(LABEL_W);
      // The same flat-until-focused input recipe used by prompt dialogs.
      const input = new Input({ bare: true }).flat().ariaLabel("User name").grow().minW(0);
      // Pre-populate: an existing screen name (a re-login after Log Off) is
      // kept; first-run boot seeds a random one. Either way the field is
      // non-empty (so Log On is enabled) and selected, so the user can accept
      // or type over it.
      input.value(current()?.screenName || autogenScreenName());

      // Re-roll button: cycle through period-correct random screen names so
      // the user can shop for one by clicking instead of typing.
      const shuffle = new Button()
        .dialog()
        .type("button")
        .ariaLabel("Random name")
        .minW(0)
        .padX(9)
        .size(18)
        .flexNone()
        .flexRow()
        .items("center")
        .justify("center")
        .child(new Icon("shuffle-hn"));
      shuffle.tooltip("Random name");

      const fieldRow = new Box()
        .flexRow()
        .gap(FIELD_GAP)
        .items("center")
        .child(label)
        .child(input)
        .child(shuffle);

      const form = new Box().padX(FORM_PAD_X).padT(18).padB(8).child(fieldRow);
      bodyBox.child(form);

      // OK's left edge lines up with the username field (form pad + label
      // column + field gap).
      const btnsBox = new Box()
        .flexRow()
        .justify("start")
        .flexNone()
        .gap(8)
        .padL(FORM_PAD_X + LABEL_W + FIELD_GAP)
        .padR(FORM_PAD_X)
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
      let win: Window | null = null;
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
        if (win) semanticWindowHandle(win)?.takeModalTeardown()?.(); // close the login modal
        if (ownCurtain) dismissBootCurtain(c); // Log Off: lift its own curtain
        // boot: leave the curtain for runBootSession to lift
        resolve();
      };

      logOn.onClick(() => finish(true));
      btnsBox.child(logOn);
      if (!required) {
        const cancel = new Button("Cancel").dialog();
        cancel.onClick(() => finish(false));
        btnsBox.child(cancel);
      }

      // required boot login can't be dismissed except by logging on; Log Off
      // can cancel via Esc / backdrop / titlebar ×.
      mountPanel({
        title: "Log On to Yore",
        body: bodyBox,
        buttons: btnsBox,
        noClose: required,
        onDismiss: required ? null : () => finish(false),
      }).then((w) => {
        win = w;
        off = pushHandler("boot-login", (e) => {
          if (e.key === "Enter") {
            if (!logOn.isDisabled()) finish(true);
            return true;
          }
          if (e.key === "Escape" && !required) {
            finish(false);
            return true;
          }
          return false;
        });
        scheduleFrame(() => {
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
  await resetBrowserStorage();
  reloadPage();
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
        // Screen modal by design: this is a system-level question (erase the whole
        // computer) raised from the log-on panel, with no application window it
        // could belong to.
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
      const { Box, Para, Select, Button, foregroundColor: fg, em } = tk;

      const bodyBox = dialogBodyBox(Box);

      bodyBox.child(new Para("What do you want the computer to do?").m(0).mB(12));

      const select = new Select(
        Object.entries(ACTIONS).map(([value, a]) => ({ value, label: a.label })),
      )
        .wFull()
        .boxBorder()
        .mB(10);
      select.value("logoff");
      bodyBox.child(select);

      const desc = new Para().m(0).minH(em(2.4)).size(15).color(fg(0.7));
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
      let win: Window | null = null;
      const close = () => {
        if (off) off();
        if (win) semanticWindowHandle(win)?.takeModalTeardown()?.();
        dismissBootCurtain(c);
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
        body: bodyBox,
        buttons: btnsBox,
        onDismiss: () => finish(false),
      }).then((w) => {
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
        scheduleFrame(() => ok.focus());
      });
    });
  });
}

function mobileWarningDismissed() {
  return readLocalStorage(MOBILE_WARN_KEY) === "1";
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
      const cb = new Checkbox("Don't show this again").size(16);
      bodyBox.child(cb);

      const btnsBox = dialogButtonsBox(Box);
      const ok = new Button("OK").dialog({ primary: true });
      btnsBox.child(ok);

      let off: (() => void) | null = null;
      let finished = false;
      let win: Window | null = null;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (cb.isChecked()) {
          writeLocalStorage(MOBILE_WARN_KEY, "1");
        }
        if (off) off();
        if (win) semanticWindowHandle(win)?.takeModalTeardown()?.();
        resolve();
      };
      ok.onClick(finish);

      mountPanel({
        title: "Display Notice",
        body: bodyBox,
        buttons: btnsBox,
        onDismiss: finish,
      }).then((w) => {
        win = w;
        off = pushHandler("boot-mobile-warning", (e) => {
          if (e.key === "Enter" || e.key === "Escape") {
            finish();
            return true;
          }
          return false;
        });
        scheduleFrame(() => ok.focus());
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
// main.js after the system is brought up post-login. With the readout up, it
// first holds the curtain until the readout has been legible for its floor
// (skipped under automation and reduced motion).
export async function revealDesktop(): Promise<void> {
  if (readoutShownAt !== null) {
    const wait = bootFloorRemaining(
      readoutShownAt,
      performance.now(),
      isAutomatedBrowser() || prefersReducedMotion(),
    );
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    readoutShownAt = null;
  }
  readoutActive = false;
  if (bootCurtain) {
    dismissBootCurtain(bootCurtain);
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
  writeSessionStorage(LOGGED_OUT_KEY, "1");
  makeCurtain();
  logoutChime();
  try {
    const reg = await import("../sdk/system/apps.ts");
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
  setTimeout(reloadPage, 450);
}
