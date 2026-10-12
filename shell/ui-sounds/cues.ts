// UI cues — short synthesized ticks in the 2advanced idiom. Pure
// data: sounds.ts plays each step through playSystemTone (master gain).
import type { SystemToneOptions } from "../../sdk/platform/audio.ts";

export type CueKind = "open" | "close" | "minimize" | "restore" | "menu" | "hover";

const tone = (o: Partial<SystemToneOptions> & { frequency: number }): SystemToneOptions => ({
  duration: 0.03,
  volume: 0.03,
  waveform: "square",
  decay: 0,
  ...o,
});

export const CUES: Record<CueKind, readonly SystemToneOptions[]> = {
  open: [tone({ frequency: 1200 }), tone({ frequency: 1800, delay: 0.035 })],
  close: [
    tone({
      frequency: 900,
      endFrequency: 300,
      duration: 0.09,
      volume: 0.04,
      waveform: "triangle",
    }),
  ],
  minimize: [tone({ frequency: 700, duration: 0.04, waveform: "sine" })],
  restore: [tone({ frequency: 1000, duration: 0.04, waveform: "sine" })],
  menu: [tone({ frequency: 2400, duration: 0.012, volume: 0.02 })],
  hover: [tone({ frequency: 1700, duration: 0.009, volume: 0.012 })],
};
