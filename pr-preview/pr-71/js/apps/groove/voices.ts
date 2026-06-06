// Groove's 8 synthesized drum voices as INERT pc-os/audio VoiceSpecs — a 1:1 port
// of v1's legacy/apps/groove/drums.js synthesis (oscillator/noise + envelopes),
// expressed as plain data the cap synthesizes host-side. Pure → bun-testable.
import type { VoiceSpec } from "pc-os/audio";

export interface GrooveVoice {
  id: string;
  label: string;
  spec: VoiceSpec;
}

// kick: sine pitch-env 140→45 over ~180ms, punchy click. (drums.js playKick)
const kick: VoiceSpec = {
  layers: [{ osc: { type: "sine", freq: 140, rampTo: 45, rampTime: 0.18 }, peak: 1.0, attack: 0.003, decay: 0.32, stop: 0.35 }],
};
// snare: high-passed noise body + a quick triangle blip. (playSnare)
const snare: VoiceSpec = {
  layers: [
    { noise: true, filter: { type: "highpass", freq: 1500 }, peak: 0.6, attack: 0.002, decay: 0.18, stop: 0.2 },
    { osc: { type: "triangle", freq: 220, rampTo: 110, rampTime: 0.06 }, peak: 0.3, attack: 0.002, decay: 0.1, stop: 0.12 },
  ],
};
// closed/open hat: high-passed noise, short vs long decay. (hat 0.05 / 0.3)
const hatc: VoiceSpec = { layers: [{ noise: true, filter: { type: "highpass", freq: 6000 }, peak: 0.35, attack: 0.001, decay: 0.05, stop: 0.07 }] };
const hato: VoiceSpec = { layers: [{ noise: true, filter: { type: "highpass", freq: 6000 }, peak: 0.35, attack: 0.001, decay: 0.3, stop: 0.32 }] };
// clap: three quick band-passed noise bursts + a longer tail. (playClap)
const clapBurst = (delay: number): VoiceSpec["layers"][number] => ({
  noise: true, filter: { type: "bandpass", freq: 1100, q: 0.6 }, peak: 0.5, attack: 0.002, decay: delay + 0.018, stop: delay + 0.02, delay,
});
const clap: VoiceSpec = {
  layers: [
    clapBurst(0), clapBurst(0.012), clapBurst(0.024),
    { noise: true, filter: { type: "bandpass", freq: 1100, q: 0.6 }, peak: 0.18, attack: 0.002, decay: 0.22, stop: 0.24 },
  ],
};
// tom: sine kick at a higher pitch, slower decay. (playTom)
const tom: VoiceSpec = { layers: [{ osc: { type: "sine", freq: 220, rampTo: 95, rampTime: 0.25 }, peak: 0.8, attack: 0.004, decay: 0.4, stop: 0.42 }] };
// cowbell-ish two-square pair. (playPerc)
const perc: VoiceSpec = {
  layers: [
    { osc: { type: "square", freq: 800 }, peak: 0.18, attack: 0.002, decay: 0.18, stop: 0.2 },
    { osc: { type: "square", freq: 540 }, peak: 0.18, attack: 0.002, decay: 0.18, stop: 0.2 },
  ],
};
// ride: band-passed noise with a long tail. (playRide)
const ride: VoiceSpec = { layers: [{ noise: true, filter: { type: "bandpass", freq: 5200, q: 0.5 }, peak: 0.25, attack: 0.003, decay: 0.6, stop: 0.62 }] };

export const VOICES: readonly GrooveVoice[] = [
  { id: "kick", label: "KICK", spec: kick },
  { id: "snare", label: "SNARE", spec: snare },
  { id: "hatc", label: "HAT-C", spec: hatc },
  { id: "hato", label: "HAT-O", spec: hato },
  { id: "clap", label: "CLAP", spec: clap },
  { id: "tom", label: "TOM", spec: tom },
  { id: "perc", label: "PERC", spec: perc },
  { id: "ride", label: "RIDE", spec: ride },
];
