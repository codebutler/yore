// Cyber FX sound scheme: window + Start-menu bus topics → short cues.
// Subscribes once; reads the pref per event so the Appearance toggle needs
// no reinstall.
import { on } from "../bus.ts";
import { audioState, ensureAudio, playSystemTone, resumeAudio } from "../../sdk/platform/audio.ts";
import { TOPIC_WINDOW_OPENED } from "../window-manager/index.ts";
import {
  TOPIC_BEFORE_CLOSE,
  TOPIC_BEFORE_MINIMIZE,
  TOPIC_WINDOW_RESTORED,
} from "../window-actions.ts";
import { TOPIC_START_MENU_OPENED } from "../taskbar/start-menu.ts";
import { cyberSounds } from "../window-effects/prefs.ts";
import type { WindowHandle } from "../../sdk/platform/window.ts";
import { CUES, type CueKind } from "./cues.ts";
import { createThrottle } from "./throttle.ts";

// How long a resume may take and still count as "this gesture unlocked it".
const UNLOCK_GRACE_MS = 150;

export function playCue(kind: CueKind): void {
  for (const step of CUES[kind]) playSystemTone(step);
}

// Nothing unlocks the shared context at boot, so the first cue usually finds
// it missing or suspended. Inside a user gesture resume() settles at once;
// outside one it stays pending until some LATER gesture, and a suspended
// context doesn't advance currentTime — so anything queued meanwhile would
// burst out together on that click. Play only on a prompt unlock; drop the rest.
function whenAudible(play: () => void): void {
  if (audioState() === "running") {
    play();
    return;
  }
  const askedAt = performance.now();
  try {
    ensureAudio();
  } catch {
    return;
  }
  resumeAudio().then(
    () => {
      if (audioState() === "running" && performance.now() - askedAt < UNLOCK_GRACE_MS) play();
    },
    () => {},
  );
}

export function installCyberSounds(): () => void {
  const allow = createThrottle(80);
  const cue = (kind: CueKind) => {
    if (cyberSounds() && allow(kind)) whenAudible(() => playCue(kind));
  };
  const offs = [
    on<WindowHandle>(TOPIC_WINDOW_OPENED, (frame) => {
      // Document editors mount minimized and show later; stay quiet for them.
      if (!frame.flag("minimized")) cue("open");
    }),
    on(TOPIC_BEFORE_CLOSE, () => cue("close")),
    on(TOPIC_BEFORE_MINIMIZE, () => cue("minimize")),
    on(TOPIC_WINDOW_RESTORED, () => cue("restore")),
    on(TOPIC_START_MENU_OPENED, () => cue("menu")),
  ];
  return () => offs.forEach((off) => off());
}
