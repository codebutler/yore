// Reproducible measurements of the shipped system/card effect definitions.
// Timing is evidence, not a test gate on a shared development host.
import { renderTone, type ToneRenderOptions } from "../sdk/platform/tone-renderer.ts";
import { CUES } from "../shell/ui-sounds/cues.ts";

const tone = (
  frequency: number,
  duration: number,
  waveform: ToneRenderOptions["waveform"],
  volume: number,
  extra: Partial<ToneRenderOptions> = {},
): ToneRenderOptions => ({ frequency, duration, waveform, volume, decay: 0, ...extra });
const card = (
  frequency: number,
  duration: number,
  waveform: ToneRenderOptions["waveform"],
  volume: number,
  extra: Partial<ToneRenderOptions> = {},
) =>
  tone(frequency, duration, waveform, volume, {
    decay: duration,
    attack: 0.005,
    linearAttack: true,
    ...extra,
  });
const noise = (duration: number, frequency: number, volume: number, color: "white" | "pink") =>
  card(frequency, duration, "noise", volume, {
    noise: color,
    sourceDuration: duration,
    filter: { type: "bandpass", frequency, q: 1.2 },
  });

export const toneMeasurements: Record<string, ToneRenderOptions[]> = {
  beep: [tone(880, 0.12, "square", 0.05)],
  login: [523.251, 659.255, 783.991, 1046.502].map((frequency, i) =>
    tone(frequency, 0, "triangle", 0.16, { decay: i === 3 ? 0.75 : 0.5 }),
  ),
  logout: [
    tone(783.991, 0, "sine", 0.12, { decay: 0.45 }),
    tone(523.251, 0, "sine", 0.12, { decay: 0.6 }),
  ],
  deal: [card(440, 0.06, "triangle", 0.12), noise(0.05, 2400, 0.08, "white")],
  flip: [noise(0.06, 3500, 0.14, "pink")],
  place: [card(700, 0.04, "square", 0.06), card(280, 0.08, "sine", 0.1)],
  invalid: [
    card(360, 0.15, "sawtooth", 0.1, { endFrequency: 120, glideDuration: 0.15, tail: 0.025 }),
  ],
  win: [523.25, 659.25, 783.99, 1046.5].map((f) => card(f, 0.18, "triangle", 0.16)),
  ...Object.fromEntries(
    Object.entries(CUES).map(([name, steps]) => [
      `cyber-${name}`,
      steps.map((o) => ({ ...o, delay: undefined })),
    ]),
  ),
};

export function measureToneEffects(
  rate = 48000,
  names = Object.keys(toneMeasurements),
  iterations = 1,
) {
  return names.map((name) => {
    let frames = 0,
      maxMs = 0;
    for (let i = 0; i < iterations; i++) {
      frames = 0;
      const start = performance.now();
      for (const options of toneMeasurements[name]) frames += renderTone(options, rate).length;
      maxMs = Math.max(maxMs, performance.now() - start);
    }
    return { name, rate, frames, maxMs };
  });
}

if (import.meta.main)
  console.log(
    JSON.stringify(measureToneEffects(48000, process.argv[2] ? [process.argv[2]] : undefined)),
  );
