import type { AudioEnvironmentHost } from "./web-audio.ts";
import type { LegacyAudioWindow } from "./types/browser.ts";

export const browserAudioEnvironment: AudioEnvironmentHost = {
  createContext() {
    const AudioContextCtor =
      window.AudioContext || (window as LegacyAudioWindow).webkitAudioContext;
    if (!AudioContextCtor) throw new Error("Web Audio is not supported by this browser");
    return new AudioContextCtor();
  },
  hasUserActivation() {
    return !!navigator.userActivation?.isActive;
  },
};
