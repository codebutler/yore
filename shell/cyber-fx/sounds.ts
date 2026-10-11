// Cyber FX sound scheme: window + Start-menu bus topics → short cues.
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
import { fxEnabled } from "../../sdk/system/appearance/internal/window-effects.ts";
import { CUES, type CueKind } from "./cues.ts";
import { acceptCue, createThrottle } from "./throttle.ts";

export function playCue(kind: CueKind): void {
  for (const step of CUES[kind]) playSystemTone(step);
}

export function installCyberSounds(openCuesReady: () => boolean = () => true): () => void {
  const allow = createThrottle(80);
  const cue = (kind: CueKind) => {
    // Gate before priming and before the throttle. A cue dropped for a
    // missing gesture, or an open cue still inside the boot reveal, must
    // not consume the 80 ms window.
    if (!fxEnabled("uiSounds")) return;
    if (kind === "open" && !openCuesReady()) return;
    if (!acceptCue(kind, { enabled: true, openReady: true, primed: primeAudioForGesture() }, allow))
      return;
    playCue(kind);
  };
  const offs = [
    // Not yore.window.opened: every frame registers minimized and shows
    // later, so arrival is the reveal, not the registration.
    on(TOPIC_WINDOW_REVEALED, () => cue("open")),
    on(TOPIC_BEFORE_CLOSE, () => cue("close")),
    on(TOPIC_BEFORE_MINIMIZE, () => cue("minimize")),
    on(TOPIC_WINDOW_RESTORED, () => cue("restore")),
    on(TOPIC_START_MENU_OPENED, () => cue("menu")),
  ];
  return () => offs.forEach((off) => off());
}
