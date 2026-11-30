import { promiseFrom } from "../sdk/std/promise.ts";
import {
  closeWindowPresentation,
  setDialogDismiss,
} from "../sdk/system/windows/internal/window-presentation-state.ts";
import { setWindowCloseAction } from "../sdk/system/windows/internal/window-policy-state.ts";
// Boot session: the full-screen curtain shown during boot, plus the
// mobile-resolution warning and the Win2000-style login panel rendered on it.
// The curtain covers (and disables) the desktop until the user proceeds.
//
// The login + warning panels are mountWindow MODAL windows (the shared modal
// presentation: backdrop, input block, Esc and focus return on every
// renderer; there is no native <dialog> anywhere in the codebase — epic #420
// dialogs PR2)
// rendered on top of the opaque curtain — so boot/login uses the same modal
// primitive as the rest of the OS instead of hand-rolling panel chrome. The
// curtain itself stays bespoke: it's mounted synchronously at the very top of
// bootstrap (before anything is built) and is opaque, which the modal's dim
// backdrop doesn't replace. This is system chrome, not an app — module-level
// state for the live curtain is intentional (the no-module-state rule is for
// apps).

import { desktopEnvironment } from "../sdk/system/environment.ts";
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
import {
  dismissBootCurtain,
  setBootCurtainReadout,
  mountBootCurtain as mountBootCurtainSurface,
  mountEnteringBootCurtain,
  type BootCurtain,
} from "../sdk/platform/boot-presentation.ts";
import {
  readLocalStorage,
  readSessionStorage,
  removeSessionStorage,
  writeLocalStorage,
} from "../sdk/platform/storage.ts";
import { pageSearch } from "../sdk/platform/lifecycle.ts";
import { endSession } from "../sdk/platform/session.ts";

// Boot panels render their body (login form / warning) as sdk/gui toolkit
// widgets (see loadToolkit() below) — every visual property is a fluent
// call, so this module no longer depends on sdk/platform/renderer/dom/styles/yore-dialog.css's
// `.yore-dialog-body`/`.yore-dialog-buttons`/`.yore-dialog-btn` rules to render
// correctly (same discipline as sdk/system/dialog.js's PR1 conversion). The curtain
// is realized by the selected host, from the one look in boot-look.js. The
// login panel is shared toolkit composition.

// Panels share one memoized toolkit import, resolved when the boot session is
// actually rendered.
type Toolkit = typeof ToolkitModule;
let toolkitPromise: Promise<Toolkit> | null = null;
function loadToolkit() {
  return (toolkitPromise ??= import("../sdk/gui/toolkit.ts"));
}

const MOBILE_WARN_KEY = "yore.boot.mobileWarningDismissed";
// Set by the browser session host after awaited shutdown. On the next boot, runBootSession
// forces the Log On panel (even though a screen name is already stored) and
// gates the whole system bring-up on it — so "Log Off" genuinely returns to a
// pristine, nothing-running login screen rather than a soft re-auth overlay.
const LOGGED_OUT_KEY = "yore.session.loggedOut";

let bootCurtain: BootCurtain | null = null;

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
  return bootCurtain;
}

export function reportBootProgress(label: string, fraction: number) {
  if (bootCurtain) setBootCurtainReadout(bootCurtain, { label, fraction });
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
    setDialogDismiss(win, onDismiss || (() => {}));
    setWindowCloseAction(win, () => {
      onDismiss?.();
    });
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
  signal,
}: { required?: boolean; curtain?: BootCurtain | null; signal?: AbortSignal } = {}) {
  signal?.throwIfAborted();
  const ownCurtain = !curtain;
  const c = curtain || makeCurtain();
  // Log Off path: play the logoff chime the moment we put the curtain up,
  // BEFORE the relog panel paints. Boot path uses an existing curtain and
  // doesn't trigger logoff audio (nothing is being logged out of).
  if (ownCurtain) desktopEnvironment().retirement.own(logoutChime());
  return new Promise<void>((resolve, reject) => {
    loadToolkit()
      .then((tk) => {
        if (signal?.aborted) {
          resolve();
          return;
        }
        const {
          Box,
          Text,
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
          .foreground(rgb(255, 255, 255));
        const brandName = new Box().size(22).lineHeight(1.15).weight(700).text("YoreOS");
        const brandSub = new Box().size(13).mT(2).opacity(0.85).text("SloperatingSystem");
        const brand = new Box()
          .foreground(rgb(255, 255, 255))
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
        const label = new Text().text("User name:").size(16).flexNone().nowrap().w(LABEL_W);
        // The same flat-until-focused input recipe used by prompt dialogs.
        const editable = desktopEnvironment().services.textInput === true;
        const input = new Input({ bare: true })
          .flat()
          .ariaLabel("User name")
          .grow()
          .minW(0)
          .readOnly(!editable);
        // Pre-populate: an existing screen name (a re-login after Log Off) is
        // kept; first-run boot seeds a random one. Either way the field is
        // non-empty (so Log On is enabled) and selected, so the user can accept
        // or type over it.
        input.value(current()?.screenName || autogenScreenName());

        // Re-roll button: cycle through period-correct random screen names so
        // the user can shop for one by clicking instead of typing.
        const shuffle = new Button()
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

        const nameDisplay = new Text(input.getValue())
          .m(0)
          .grow()
          .minW(0)
          .nowrap()
          .overflow("hidden");
        const fieldRow = new Box()
          .flexRow()
          .gap(FIELD_GAP)
          .items("center")
          .child(label)
          .child(editable ? input : nameDisplay)
          .child(shuffle);

        const form = new Box().padX(FORM_PAD_X).padT(18).padB(8).child(fieldRow);
        bodyBox.child(form);
        if (!editable)
          form.child(
            new Text(
              "Name editing is not available on this host yet. Use your saved name or choose a random name.",
            )
              .size(13)
              .mT(8),
          );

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
          nameDisplay.text(input.getValue());
          logOn.enabled(input.getValue().trim() !== "");
        };
        input.onInput(sync);
        sync();

        shuffle.onClick(() => {
          input.value(autogenScreenName());
          sync();
          if (editable) input.selectAll();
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
          try {
            if (commit) {
              await setScreenName(name);
              signal?.throwIfAborted();
              desktopEnvironment().retirement.own(loginChime()); // plays as the panel closes / curtain lifts
            }
            if (off) off();
            if (win) await closeWindowPresentation(win); // close the login modal
            if (ownCurtain) dismissBootCurtain(c); // Log Off: lift its own curtain
            // boot: leave the curtain for runBootSession to lift
            resolve();
          } catch (error) {
            off?.();
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the original lifecycle failure, including non-Error host reasons.
            reject(error);
          }
        };

        logOn.onClick(() => finish(true));
        btnsBox.child(logOn);
        if (!required) {
          const cancel = new Button("Cancel");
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
        })
          .then((w) => {
            win = w;
            if (signal?.aborted) {
              w.dispose();
              resolve();
              return;
            }
            const abort = () => {
              if (finished) return; // A submitted identity write must settle first.
              finished = true;
              off?.();
              resolve();
            };
            signal?.addEventListener("abort", abort, { once: true });
            w.own(() => signal?.removeEventListener("abort", abort));
            off = pushHandler("boot-login", (e) => {
              if (e.key === "Enter") {
                if (logOn.isEnabled()) desktopEnvironment().retirement.own(finish(true));
                return true;
              }
              if (e.key === "Escape" && !required) {
                desktopEnvironment().retirement.own(finish(false));
                return true;
              }
              return false;
            });
            w.own(() => off?.());
            desktopEnvironment().services.scheduler.frame(() => {
              if (editable) input.selectAll();
            });
          })
          .catch(reject);
      })
      .catch(reject);
  });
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
      run: () => endSession("logoff"),
    },
    restart: {
      label: "Restart",
      desc: "End this session and start the desktop again.",
      run: () => endSession("restart"),
    },
    lock: {
      label: "Lock",
      desc: "Lock the screen — your session stays open.",
      run: () => {
        lockScreen();
      },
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
        if (ok) await endSession("reset");
      },
    },
  };

  const c = makeCurtain();
  desktopEnvironment().retirement.own(logoutChime());

  return new Promise<void>((resolve, reject) => {
    loadToolkit()
      .then((tk) => {
        const { Box, Text, Select, Button, foregroundColor: fg, em } = tk;

        const bodyBox = dialogBodyBox(Box);

        bodyBox.child(new Text("What do you want the computer to do?").m(0).mB(12));

        const select = new Select(
          Object.entries(ACTIONS).map(([value, a]) => ({ value, label: a.label })),
        )
          .wFull()
          .boxBorder()
          .mB(10);
        select.value("logoff");
        bodyBox.child(select);

        const desc = new Text().m(0).minH(em(2.4)).size(15).foreground(fg(0.7));
        bodyBox.child(desc);

        const syncDesc = () => {
          desc.text(ACTIONS[select.getValue() as keyof typeof ACTIONS].desc);
        };
        syncDesc();
        select.onChange(syncDesc);

        const btnsBox = dialogButtonsBox(Box);
        const cancel = new Button("Cancel");
        const ok = new Button("OK").dialog({ primary: true });
        btnsBox.child(cancel).child(ok);

        let off: (() => void) | null = null;
        let finished = false;
        let win: Window | null = null;
        const close = async () => {
          if (off) off();
          if (win) await closeWindowPresentation(win);
          dismissBootCurtain(c);
        };
        const finish = async (commit: boolean) => {
          if (finished) return;
          finished = true;
          const action = ACTIONS[select.getValue() as keyof typeof ACTIONS];
          // Tear the panel + curtain down before running the action: each action
          // mounts its own UI (relog curtain, lock, reset reload) on a clean stage.
          try {
            await close();
            if (commit) await action.run();
            resolve();
          } catch (error) {
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the original lifecycle failure, including non-Error host reasons.
            reject(error);
          }
        };
        cancel.onClick(() => finish(false));
        ok.onClick(() => finish(true));

        mountPanel({
          title: "Log Off Yore",
          body: bodyBox,
          buttons: btnsBox,
          onDismiss: () => finish(false),
        })
          .then((w) => {
            win = w;
            off = pushHandler("boot-logoff", (e) => {
              if (e.key === "Enter") {
                desktopEnvironment().retirement.own(finish(true));
                return true;
              }
              if (e.key === "Escape") {
                desktopEnvironment().retirement.own(finish(false));
                return true;
              }
              return false;
            });
            w.own(() => off?.());
            desktopEnvironment().services.scheduler.frame(() => ok.focus());
          })
          .catch(reject);
      })
      .catch(reject);
  });
}

function mobileWarningDismissed() {
  return readLocalStorage(MOBILE_WARN_KEY) === "1";
}

// Retro "your display may be too small" notice. Single OK button plus an
// unchecked "Don't show this again" checkbox that persists suppression.
function showMobileWarning(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    loadToolkit()
      .then((tk) => {
        const { Box, Text, Checkbox, Button } = tk;

        const bodyBox = dialogBodyBox(Box);

        bodyBox.child(
          new Text(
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
          if (win) desktopEnvironment().retirement.own(closeWindowPresentation(win));
          resolve();
        };
        ok.onClick(finish);

        mountPanel({
          title: "Display Notice",
          body: bodyBox,
          buttons: btnsBox,
          onDismiss: finish,
        })
          .then((w) => {
            win = w;
            const abort = () => {
              finished = true;
              w.dispose();
              resolve();
            };
            if (signal?.aborted) {
              abort();
              return;
            }
            signal?.addEventListener("abort", abort, { once: true });
            w.own(() => signal?.removeEventListener("abort", abort));
            off = pushHandler("boot-mobile-warning", (e) => {
              if (e.key === "Enter" || e.key === "Escape") {
                finish();
                return true;
              }
              return false;
            });
            w.own(() => off?.());
            desktopEnvironment().services.scheduler.frame(() => ok.focus());
          })
          .catch(reject);
      })
      .catch(reject);
  });
}

// Boot sequence: mobile warning (if applicable) → login (first-run, or a
// forced re-login after Log Off). Resolves once the user is logged in, leaving
// the boot curtain UP — main.js then brings the system up behind it and calls
// revealDesktop() to lift it. Gating the system bring-up on this is what makes
// first boot / post-logout truly start with nothing else running.
export async function runBootSession(
  options: { user?: string; loggedOut?: boolean; signal?: AbortSignal } = {},
) {
  const c = bootCurtain || mountBootCurtain();
  reportBootProgress("Preparing your profile…", 0.25);
  if (isMobile() && !mobileWarningDismissed()) {
    setBootCurtainReadout(c, null);
    await showMobileWarning(options.signal);
  }
  options.signal?.throwIfAborted();
  const id = await loadOrCreate();
  options.signal?.throwIfAborted();
  if (!id.screenName) {
    // Automation shortcut: `?user=<name>` seeds the screen name on boot and
    // skips the first-run Log On panel (used by the visual-regression
    // harness — see scripts/visual/). Only acts when the param is present
    // and a name is still needed.
    const bootUser = options.user ?? new URLSearchParams(pageSearch()).get("user");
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
  if (!id.screenName || options.loggedOut || isLoggedOut()) {
    setBootCurtainReadout(c, null);
    await showLogin({ required: true, curtain: c, signal: options.signal });
  }
  options.signal?.throwIfAborted();
  clearLoggedOut();
}

// Lift the boot curtain to reveal the now-fully-built desktop. Called by
// main.js after the system is brought up post-login.
export function revealDesktop(): Promise<void> {
  return promiseFrom(() => {
    if (bootCurtain) {
      dismissBootCurtain(bootCurtain);
      bootCurtain = null;
    }
  });
}
