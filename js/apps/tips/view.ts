// Tip of the Day view (sdk/gui toolkit, DOM-free). Banner with a big
// lightbulb on the left, a bold "Did You Know…" heading + the rotating tip on
// the right, and a footer row with the Show-on-StartUp checkbox and the
// Next/Close buttons.
//
// The checkbox is backed by the filesystem, not a pref: it's ticked iff an
// alias to this app lives in /Home/Library/Startup (the folder startup.js
// opens at boot). Ticking it writes that alias; unticking removes it. So the
// box always reflects reality — delete the alias in Filer and the box
// unticks, drop one in and it ticks. The alias targets `tips:startup` (the
// app's own URL scheme, see js/url-schemes.js) so a boot-time launch lands in
// openUrl() — same as Stickies. system-defaults.js seeds it on first run.

import {
  Window,
  Box,
  Label,
  Button,
  LabeledCheckbox,
  Icon,
  signal,
  computed,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { list, write, remove } from "../../vfs/index.js";

const STARTUP_DIR = "/Home/Library/Startup";
const STARTUP_NAME = "Tips";
const STARTUP_PATH = STARTUP_DIR + "/" + STARTUP_NAME;
const STARTUP_TARGET = "tips:startup";

const TIPS = [
  "Using Chrome? Turn on “HTML in canvas” in your browser flags to unlock richer, hardware-accelerated system animations.",
  "There's a real Linux kernel running inside this computer — open the Linux app and your whole filesystem is waiting at /mnt/pc, shared over 9P.",
  "The Terminal isn't a toy: it's a genuine shell running WebAssembly coreutils directly over your real files.",
  "Mail, Chirp, Wire and the messengers are pure peer-to-peer — messages and files hop straight between machines, with no server in the middle.",
  "Open a document in Text or Paint, share its link, and a friend can edit it live alongside you in real time.",
  "DOOM, ScummVM, DOSBox, TIC-80 and a rack of retro consoles all run natively here — drop in a ROM and play.",
  "The Machines app boots whole guest operating systems in a virtual x86 PC, right inside a window.",
  "Butler is an AI assistant that runs entirely on your own machine — ask it a question, or just tell it to open an app for you.",
  "Automate the whole system: write a Wren script in Scribe, or drop one into Library › Scripts to add your own commands.",
  "Every file keeps its own version history automatically — right-click any document to travel back to an earlier draft.",
  "Double-click an .iso to mount it like a real CD, then visit Add/Remove Programs to install extra software on demand.",
  "Omnia is an offline time capsule: the complete 1911 Encyclopædia Britannica and Webster's 1913 dictionary, no connection needed.",
  "Build a site in Weave and actually host it from this computer — the Server app even shows its live request log and storage.",
  "Drop an alias into Library › Startup and it opens automatically every time you log on — exactly how this very window greeted you.",
];

// ── Startup-folder backing for the checkbox ─────────────────────────────

// True when the Startup alias exists. We list the parent rather than stat
// the path: the boot orchestrator (js/startup.js) decides what auto-launches
// by listing this folder, so listing is the authoritative "will Tips open at
// startup" check — it mirrors boot behavior exactly.
async function isStartupEnabled(): Promise<boolean> {
  try {
    const items = await list(STARTUP_DIR);
    return items.some((it: { name: string }) => it.name === STARTUP_NAME);
  } catch {
    return false;
  }
}

async function setStartupEnabled(on: boolean): Promise<void> {
  if (on) {
    await write(STARTUP_PATH, { type: "shortcut", target: STARTUP_TARGET, icon: "px-lightbulb" });
  } else {
    try {
      await remove(STARTUP_PATH);
    } catch (err) {
      if ((err as { code?: string })?.code !== "ENOENT") throw err;
    }
  }
}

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
  requestClose(): void;
}

function tipsView(cx: ViewCx, hooks: Hooks): { root: Window } & Omit<TipsView, "dispose"> {
  const tipIndex = signal(0);
  const startup = signal(false);

  function nextTip(): void {
    tipIndex.set((tipIndex.get() + 1) % TIPS.length);
  }

  async function refresh(): Promise<void> {
    startup.set(await isStartupEnabled());
  }

  const check = new LabeledCheckbox("Show Tips on StartUp")
    .bindChecked(startup)
    .onChange(async (on) => {
      try {
        await setStartupEnabled(on);
        startup.set(on);
      } catch (e) {
        console.error("[tips] failed to update startup item", e);
        // Re-sync the box to the real filesystem state on failure.
        await refresh();
      }
    });

  // flexRow() FIRST — it also sets align-items:center, which items() then
  // overrides (the bulb hangs at the top of the full-height accent band).
  const banner = new Box()
    .flexRow()
    .flexNone()
    .w(96)
    .items("start")
    .justify("center")
    .padY(16)
    .padX(0)
    .bg(accent(0.1))
    .borderRight(fg(0.15))
    .child(new Icon("lightbulb").w(44).h(44).bg(accent(0.95)));

  const content = new Box()
    .flexCol()
    .grow()
    .minW(0)
    .gap(8)
    .padY(14)
    .padX(16)
    .child(new Label().size(22).weight(700).text("Did You Know…"))
    .child(
      new Label()
        .size(15)
        .lineHeight(1.4)
        .color(fg(0.8))
        .bindText(computed(() => TIPS[tipIndex.get() % TIPS.length])),
    );

  const footer = new Box()
    .flexRow()
    .flexNone()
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
        .child(new Button("Next Tip").minW(84).onClick(nextTip))
        .child(new Button("Close").minW(84).onClick(() => hooks.requestClose())),
    );

  // items("stretch") undoes flexRow()'s align-items:center so the banner
  // column stretches to the row's full height (the classic layout).
  const root = new Window(cx.chrome)
    .fill()
    .child(new Box().flexRow().items("stretch").grow().minH(0).child(banner).child(content))
    .child(footer);

  return { root, nextTip, refresh };
}

export function buildTipsView(chrome: WindowChrome, hooks: Hooks): TipsView {
  const { nextTip, refresh, dispose } = mountView(chrome, (cx) => tipsView(cx, hooks));
  return { nextTip, refresh, dispose };
}
