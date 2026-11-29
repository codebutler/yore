// UI sound scheme: window and menu events → short cues.
// Subscribes once; reads the pref per event so the Appearance toggle needs
// no reinstall.
import { on } from "../../sdk/system/bus.ts";
import { playSystemTone, primeAudioForGesture } from "../../sdk/platform/audio.ts";
import {
  TOPIC_BEFORE_CLOSE,
  TOPIC_BEFORE_MINIMIZE,
  TOPIC_WINDOW_RESTORED,
  TOPIC_WINDOW_REVEALED,
} from "../../sdk/system/windows.ts";
import { TOPIC_START_MENU_OPENED } from "../taskbar/start-menu.ts";
import { onMenuItemHover } from "../../sdk/gui/menu.ts";
import {
  fxEnabled,
  TOPIC_FX_CHANGED,
} from "../../sdk/system/appearance/internal/window-effects.ts";
import { CUES, type CueKind } from "./cues.ts";
import { acceptCue, createThrottle } from "./throttle.ts";

export function playCue(kind: CueKind): void {
  for (const step of CUES[kind]) playSystemTone(step);
}

export function installUiSounds(openCuesReady: () => boolean = () => true): () => void {
  const allow = createThrottle(80);
  const allowHover = createThrottle(120);
  const cue = (kind: CueKind) => {
    // Gate before priming and before the throttle. A cue dropped for a
    // missing gesture, or an open cue still inside the boot reveal, must
    // not consume the 80 ms window.
    if (!fxEnabled("uiSounds")) return;
    if (kind === "open" && !openCuesReady()) return;
    if (
      !acceptCue(
        kind,
        { enabled: true, openReady: true, primed: primeAudioForGesture() },
        kind === "hover" ? allowHover : allow,
      )
    )
      return;
    playCue(kind);
  };
  const offs = [
    // Not yore.window.opened: every frame registers minimized and shows
    // later, so arrival is the reveal, not the registration.
    on(TOPIC_WINDOW_REVEALED, () => {
      cue("open");
    }),
    on(TOPIC_BEFORE_CLOSE, () => {
      cue("close");
    }),
    on(TOPIC_BEFORE_MINIMIZE, () => {
      cue("minimize");
    }),
    on(TOPIC_WINDOW_RESTORED, () => {
      cue("restore");
    }),
    on(TOPIC_START_MENU_OPENED, () => {
      cue("menu");
    }),
    onMenuItemHover(() => {
      cue("hover");
    }),
    on<{ name: string; on: boolean }>(TOPIC_FX_CHANGED, ({ name, on: enabled }) => {
      if (name === "uiSounds" && enabled) primeAudioForGesture();
    }),
  ];
  return () => {
    offs.forEach((off) => {
      off();
    });
  };
}
