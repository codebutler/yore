import type { AudioEnvironmentHost } from "./web-audio.ts";
import type { LegacyAudioWindow } from "./types/browser.ts";

export const browserAudioEnvironment: AudioEnvironmentHost = {
  createContext() {
    const browser: Partial<typeof window> & Pick<LegacyAudioWindow, "webkitAudioContext"> = window;
    const AudioContextCtor = browser.AudioContext || browser.webkitAudioContext;
    if (!AudioContextCtor) throw new Error("Web Audio is not supported by this browser");
    return new AudioContextCtor();
  },
  hasUserActivation() {
    const browser: Partial<Navigator> = navigator;
    return !!browser.userActivation?.isActive;
  },
};
