// Tip of the Day view (sdk/gui toolkit, DOM-free). Banner with a big
// lightbulb on the left, a bold "Did You Know…" heading + the rotating tip on
// the right, and a footer row with the Show-on-StartUp checkbox and the
// Next/Close buttons.
//
// The checkbox is backed by the filesystem, not a pref: it's ticked iff an
// alias to this app lives in /Home/Library/startup (the folder startup.js
// opens at boot). Ticking it writes that alias; unticking removes it. So the
// box always reflects reality — delete the alias in Filer and the box
// unticks, drop one in and it ticks. The alias targets `tips:startup` (the
// app's own URL scheme, see sdk/system/urls.js) so a boot-time launch lands in
// openUrl() — same as Stickies. system-defaults.js seeds it on first run.

import { signal, computed, onCleanup } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  Checkbox,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { now } from "../../sdk/std/time.ts";
import { tipIndexForDate } from "./tips.ts";
import { isStartupEnabled, setStartupEnabled } from "./store.ts";

export interface TipsView {
  /** Advance to the next tip (the Next Tip button's action). */
  nextTip(): void;
  /** Re-sync the checkbox with the Startup folder (run on every show —
   *  the user may have deleted the alias in Filer in the meantime). */
  refresh(): Promise<void>;
  dispose(): void;
}

interface Hooks {
  // The Close button quits the app; the instance wires this to quitApp.
  requestClose(): unknown;
  /** What it tells, in order. */
  readonly tips: readonly string[];
}

function tipsView(cx: ViewCx, hooks: Hooks): { root: Window } & Omit<TipsView, "dispose"> {
  // Open on today's tip — deterministic per calendar day, identical for
  // everyone. Next Tip advances from there.
  const { tips } = hooks;
  const tipIndex = signal(tipIndexForDate(new Date(now()), tips.length));
  const startup = signal(false);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  function nextTip(): void {
    tipIndex.set((tipIndex.get() + 1) % tips.length);
  }

  // User verbs are ACTIONS — one name that the buttons, the keymap, and
  // scripting all dispatch. (Keyboard is an addition over the classic app,
  // which had none.)
  cx.action("next-tip", nextTip);
  cx.action("close", () => hooks.requestClose());
  cx.bindKeys({ n: "next-tip", escape: "close" });

  async function refresh(): Promise<void> {
    const enabled = await isStartupEnabled();
    if (!disposed) startup.set(enabled);
  }

  async function changeStartup(on: boolean): Promise<void> {
    try {
      await setStartupEnabled(on);
      if (!disposed) startup.set(on);
    } catch (e) {
      console.error("[tips] failed to update startup item", e);
      // Re-sync the box to the real filesystem state on failure.
      await refresh();
    }
  }
  const check = new Checkbox("Show Tips on StartUp").bindChecked(startup).onChange((on) => {
    const environment = mountedEnvironmentOf(cx.window);
    const completion = changeStartup(on);
    if (environment) environment.retirement.own(completion);
    else
      completion.catch((error: unknown) => {
        try {
          console.error("[tips] startup action failed", error);
        } catch {
          /* A detached view's reporter must not create another rejection. */
        }
      });
  });

  // flexRow() FIRST — it also sets align-items:center, which items() then
  // overrides (the bulb hangs at the top of the full-height accent band).
  const banner = new Box()
    .flexRow()
    .shrink(0)
    .w(96)
    .items("start")
    .justify("center")
    .padY(16)
    .padX(0)
    .background(accent(0.1))
    .borderRight(fg(0.15))
    .child(new Icon("lightbulb").w(44).h(44).foreground(accent(0.95)));

  const content = new Box()
    .flexCol()
    .grow()
    .minW(0)
    .gap(8)
    .padY(14)
    .padX(16)
    .child(new Text().size(22).weight("bold").text("Did You Know…"))
    .child(
      new Text()
        .size(15)
        .lineHeight(1.4)
        .foreground(fg(0.8))
        .bindText(
          computed(() => {
            const tip = tips[tipIndex.get() % tips.length];
            if (!tip) throw new Error("Tips catalog is empty");
            return tip;
          }),
        ),
    );

  const footer = new Box()
    .flexRow()
    .shrink(0)
    .items("center")
    .justify("between")
    .gap(12)
    .padY(10)
    .padX(14)
    .borderTop(fg(0.15))
    .child(check)
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .child(
          new Button().text("Next Tip").onClick(() => {
            cx.dispatch("next-tip");
          }),
        )
        .child(
          new Button().text("Close").onClick(() => {
            cx.dispatch("close");
          }),
        ),
    );

  // items("stretch") undoes flexRow()'s align-items:center so the banner
  // column stretches to the row's full height (the classic layout).
  const root = cx.window;
  root.fill();
  root
    .child(new Box().flexRow().items("stretch").grow().minH(0).child(banner).child(content))
    .child(footer);

  return { root, nextTip, refresh };
}

export function buildTipsView(window: Window, hooks: Hooks): TipsView {
  const {
    handle: { nextTip, refresh },
    dispose,
  } = mountView(window, (cx) => tipsView(cx, hooks));
  return { nextTip, refresh, dispose };
}
