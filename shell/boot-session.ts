import { promiseFrom } from "../sdk/std/promise.ts";
// Boot session: the full-screen curtain shown during boot, plus the
// mobile-resolution warning and the Win2000-style login panel rendered on it.
// The curtain covers (and disables) the desktop until the user proceeds.
//
// The login + warning panels are modal Windows shown through Window.showDialog
// (the shared modal presentation: backdrop, input block, initial focus,
// Enter/Esc and focus return on every renderer) rendered on top of the opaque
// curtain — so boot/login uses the same modal primitive as the rest of the OS
// instead of hand-rolling panel chrome. The curtain itself stays bespoke: it's
// mounted synchronously at the very top of bootstrap (before anything is built)
// and is opaque, which the modal's dim backdrop doesn't replace. This is system
// chrome, not an app — module-level state for the live curtain is intentional
// (the no-module-state rule is for apps).

import { desktopEnvironment } from "../sdk/system/environment.ts";
import { isMobile } from "../sdk/system/environment/internal/mobile.ts";
import { setScreenName } from "../sdk/system/identity.ts";
import { loadOrCreate, current } from "../sdk/system/identity/internal/keys.ts";

import { autogenScreenName } from "../sdk/system/identity/internal/screen-names.ts";
import { loginChime, logoutChime } from "../sdk/system/audio/internal/system-sounds.ts";
import { confirmDialog } from "../sdk/system/dialog.ts";
import { lockScreen } from "../sdk/system/screensaver.ts";
import type * as ToolkitModule from "../sdk/gui/toolkit.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import type { JsonValue } from "../sdk/std/json-value.ts";
import {
  dismissBootCurtain,
  setBootCurtainReadout,
  mountBootCurtain as mountBootCurtainSurface,
  mountEnteringBootCurtain,
  type BootCurtain,
} from "../sdk/platform/boot-presentation.ts";
import { readSessionStorage, removeSessionStorage } from "../sdk/platform/storage.ts";
import { pageSearch } from "../sdk/platform/lifecycle.ts";
import {
  actOnComputer,
  canResetSession,
  computerActions,
  endSession,
} from "../sdk/platform/session.ts";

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

// Present a boot panel through Window.showDialog on top of the opaque curtain.
// When `signal` aborts while the panel is open, Window.showDialog closes the
// window without answering and this helper resolves null so boot finishes
// cleanly.
async function showBootDialog(win: Window, signal?: AbortSignal): Promise<JsonValue> {
  if (signal?.aborted) return null;
  const answer = win.showDialog(null, null, desktopEnvironment(), undefined, undefined, signal);
  if (!signal) return answer;
  return new Promise<JsonValue>((resolve, reject) => {
    const onAbort = () => {
      resolve(null);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void answer.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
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

        const mobile = isMobile();

        // Win2000 logon proportions on desktop: edge-to-edge branded banner,
        // then a padded form with the label sitting LEFT of the field. On
        // mobile, fit narrow 360–390px screens cleanly with zero horizontal
        // overflow, stacking the label above the input + shuffle row and
        // giving touch controls ≥44px targets.
        const bodyBox = dialogBodyBox(Box)
          .minW(mobile ? 0 : 420)
          .wFull()
          .padX(0)
          .padT(0)
          .padB(0);

        // Shared horizontal inset for the form + button row, so the OK button
        // can sit under the username field on desktop.
        const FORM_PAD_X = mobile ? 16 : 20;
        const LABEL_W = 96;
        const FIELD_GAP = 8;

        // Branded banner — accent gradient strip with the computer glyph,
        // wordmark, and tagline.
        const logo = new Icon("computer")
          .ariaHidden()
          .w(mobile ? 40 : 48)
          .h(mobile ? 40 : 48)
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
          .gap(mobile ? 12 : 14)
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
          .padX(mobile ? 14 : 16)
          .padY(mobile ? 12 : 14)
          .border(accent(0.45))
          .children([bannerTexture, bannerContent]);
        bodyBox.child(banner);

        // Win2000 puts "User name:" to the LEFT of the field on desktop;
        // mobile stacks the label above the input + shuffle row.
        const label = new Text().text("User name:").size(16).flexNone().nowrap();
        if (mobile) label.mB(6);
        else label.w(LABEL_W);
        // The same flat-until-focused input recipe used by prompt dialogs.
        const editable = desktopEnvironment().services.textInput === true;
        const input = new Input({ bare: true })
          .flat()
          .ariaLabel("User name")
          .grow()
          .minW(0)
          .readOnly(!editable);
        if (mobile) input.minH(44);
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
          .minW(mobile ? 44 : 0)
          .padX(mobile ? 0 : 9)
          .size(18)
          .flexNone()
          .flexRow()
          .items("center")
          .justify("center")
          .child(new Icon("shuffle-hn"));
        if (mobile) shuffle.w(44).h(44).minH(44);
        shuffle.tooltip("Random name");

        const nameDisplay = new Text(input.getValue())
          .m(0)
          .grow()
          .minW(0)
          .nowrap()
          .overflow("hidden");
        const form = new Box()
          .flexCol()
          .padX(FORM_PAD_X)
          .padT(mobile ? 14 : 18)
          .padB(8);
        if (mobile) {
          const inputRow = new Box()
            .flexRow()
            .gap(FIELD_GAP)
            .items("center")
            .wFull()
            .child(editable ? input : nameDisplay)
            .child(shuffle);
          form.child(label).child(inputRow);
        } else {
          const fieldRow = new Box()
            .flexRow()
            .gap(FIELD_GAP)
            .items("center")
            .child(label)
            .child(editable ? input : nameDisplay)
            .child(shuffle);
          form.child(fieldRow);
        }
        bodyBox.child(form);
        if (!editable)
          form.child(
            new Text(
              "Name editing is not available on this host yet. Use your saved name or choose a random name.",
            )
              .size(13)
              .mT(8),
          );

        // On desktop, OK's left edge lines up with the username field; on
        // mobile, align actions cleanly across the full form width.
        const btnsBox = new Box()
          .flexRow()
          .justify(mobile ? "end" : "start")
          .flexNone()
          .gap(8)
          .padL(mobile ? FORM_PAD_X : FORM_PAD_X + LABEL_W + FIELD_GAP)
          .padR(FORM_PAD_X)
          .padT(mobile ? 8 : 4)
          .padB(14);

        const logOn = new Button("OK").dialog({ primary: true });
        if (mobile) logOn.minH(44).minW(88);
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

        const win = new tk.Window({
          frame: {
            name: "boot-login",
            dialog: "alert",
            noResize: true,
            noActivate: true,
            noClose: required,
          },
        }).title("Log On to Yore");

        logOn.onClick(() => {
          const name = input.getValue().trim();
          if (!name) return; // refuse an empty name without locking the dialog
          void win.close(name);
        });
        btnsBox.child(logOn);
        if (!required) {
          const cancel = new Button("Cancel").cancelButton(true);
          if (mobile) cancel.minH(44).minW(88);
          cancel.onClick(() => void win.close(null));
          btnsBox.child(cancel);
        }

        win.children([bodyBox, btnsBox]);

        // required boot login can't be dismissed except by logging on; Log Off
        // can cancel via Esc / backdrop / titlebar ×.
        showBootDialog(win, signal)
          .then(async (chosen) => {
            if (typeof chosen === "string" && chosen) {
              await setScreenName(chosen);
              signal?.throwIfAborted();
              desktopEnvironment().retirement.own(loginChime()); // plays as the panel closes / curtain lifts
            }
            if (ownCurtain) dismissBootCurtain(c); // Log Off: lift its own curtain
            // boot: leave the curtain for runBootSession to lift
            resolve();
          })
          .catch(reject);
      })
      .catch(reject);
  });
}

// "Log Off pc" dialog — the Win2000-style shut-down panel. A dropdown of
// system actions (Log Off, Lock, Factory Reset; Shut Down, Restart and Sleep
// where the computer is the desktop's own) with a one-line description, plus
// OK / Cancel. Routed from the Start menu's "Log Off…" and "Shut Down…" items.
// Lives here as system chrome alongside the login/boot panels it hands off to.
export function showLogOffDialog(first: "logoff" | "shutdown" = "logoff") {
  const computer = computerActions();
  const ACTIONS = {
    logoff: {
      label: "Log off",
      desc: "End this session and return to the Log On screen.",
      run: () => endSession("logoff"),
    },
    shutdown: {
      label: "Shut down",
      desc: "Close all programs and turn the computer off.",
      run: () => actOnComputer("shutdown"),
    },
    reboot: {
      label: "Restart",
      desc: "Close all programs and start the computer again.",
      run: () => actOnComputer("reboot"),
    },
    sleep: {
      label: "Sleep",
      desc: "Use little power — your programs stay open, behind the lock.",
      run: () => actOnComputer("sleep"),
    },
    restart: computer.includes("reboot")
      ? {
          label: "Restart Yore only",
          desc: "Close all programs and start the desktop again. The computer stays on.",
          run: () => endSession("restart"),
        }
      : {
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

  const offered = (action: string) =>
    action === "reset"
      ? canResetSession()
      : !["shutdown", "reboot", "sleep"].includes(action) ||
        (computer as readonly string[]).includes(action);

  const c = makeCurtain();
  desktopEnvironment().retirement.own(logoutChime());

  return new Promise<void>((resolve, reject) => {
    loadToolkit()
      .then((tk) => {
        const { Box, Text, Select, Button, foregroundColor: fg, em } = tk;

        const bodyBox = dialogBodyBox(Box);

        bodyBox.child(new Text("What do you want the computer to do?").m(0).mB(12));

        const select = new Select(
          Object.entries(ACTIONS)
            .filter(([value]) => offered(value))
            .map(([value, a]) => ({ value, label: a.label })),
        )
          .wFull()
          .boxBorder()
          .mB(10);
        select.value(first);
        bodyBox.child(select);

        // Of one width: the panel does not move as another line is chosen.
        const desc = new Text().m(0).w(288).minH(em(2.4)).size(15).foreground(fg(0.7));
        bodyBox.child(desc);

        const syncDesc = () => {
          desc.text(ACTIONS[select.getValue() as keyof typeof ACTIONS].desc);
        };
        syncDesc();
        select.onChange(syncDesc);

        const btnsBox = dialogButtonsBox(Box);
        const cancel = new Button("Cancel").cancelButton(true);
        const ok = new Button("OK").dialog({ primary: true });
        btnsBox.child(cancel).child(ok);

        const win = new tk.Window({
          frame: {
            name: "boot-logoff",
            dialog: "alert",
            noResize: true,
            noActivate: true,
          },
        })
          .title(first === "shutdown" ? "Shut Down" : "Log Off Yore")
          .children([bodyBox, btnsBox]);

        cancel.onClick(() => void win.close(null));
        ok.onClick(() => void win.close(select.getValue()));

        showBootDialog(win)
          .then(async (choice) => {
            // Tear the curtain down before running the action: each action
            // mounts its own UI (relog curtain, lock, reset reload) on a clean stage.
            dismissBootCurtain(c);
            if (typeof choice === "string" && choice in ACTIONS) {
              await ACTIONS[choice as keyof typeof ACTIONS].run();
            }
            resolve();
          })
          .catch(reject);
      })
      .catch(reject);
  });
}

// Boot sequence: login (first-run, or a forced re-login after Log Off).
// Resolves once the user is logged in, leaving the boot curtain UP — main.js
// then brings the system up behind it and calls revealDesktop() to lift it.
// Gating the system bring-up on this is what makes first boot / post-logout
// truly start with nothing else running. Mobile mode is first-class, so no
// obsolete 800×600 display warning is shown.
export async function runBootSession(
  options: { user?: string; loggedOut?: boolean; signal?: AbortSignal } = {},
) {
  const c = bootCurtain || mountBootCurtain();
  reportBootProgress("Preparing your profile…", 0.25);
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
