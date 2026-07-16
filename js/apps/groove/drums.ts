// Synthesized drum voices. Each function takes the shared AudioContext +
// destination node + the WebAudio time at which the hit should sound, and
// schedules whatever oscillators/noise + envelopes the voice needs. The
// scheduler in index.js queues these ahead of time using audioCtx.currentTime
// so timing is sample-accurate regardless of main-thread jitter.
//
// Stays .js (not ported to the strict no-DOM .ts gate, #438 F3 audit): every
// export takes a live AudioContext/AudioBuffer/AudioNode — lib-dom types the
// no-DOM tsconfig (tsconfig.nodom.json, lib es2022+webworker) deliberately
// excludes — so this module can't join that gate without faking the Web
// Audio API's types. It's still checked loosely via jsconfig.json.

let noiseBuffer: { sampleRate: any; getChannelData: (arg0: number) => any; } = null;
function getNoiseBuffer(ctx: { sampleRate: number; createBuffer: (arg0: number, arg1: number, arg2: any) => any; }) {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const len = ctx.sampleRate * 1; // 1s of white noise — re-used for every hit
  noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const ch = noiseBuffer.getChannelData(0);
  for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
  return noiseBuffer;
}

function noiseSrc(ctx: { createBufferSource: () => any; }) {
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  src.loop = true;
  return src;
}

// Sine kick: pitch envelope from ~140Hz down to ~50Hz over ~80ms with a
// brief amp click. Reads punchy at low volumes.
function playKick(ctx: { createOscillator: () => any; createGain: () => any; }, dest: any, t: number, vel = 1) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(140, t);
  osc.frequency.exponentialRampToValueAtTime(45, t + 0.18);
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(1.0 * vel, t + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
  osc.connect(gain).connect(dest);
  osc.start(t);
  osc.stop(t + 0.35);
}

// 808-style snare: noise + a quick triangle blip for "body".
function playSnare(ctx: { createBiquadFilter: () => any; createGain: () => any; createOscillator: () => any; }, dest: any, t: number, vel = 1) {
  const noise = noiseSrc(ctx);
  const noiseFilter = ctx.createBiquadFilter();
  noiseFilter.type = "highpass";
  noiseFilter.frequency.value = 1500;
  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0, t);
  noiseGain.gain.linearRampToValueAtTime(0.6 * vel, t + 0.002);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
  noise.connect(noiseFilter).connect(noiseGain).connect(dest);
  noise.start(t);
  noise.stop(t + 0.2);

  const osc = ctx.createOscillator();
  const oscGain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(220, t);
  osc.frequency.exponentialRampToValueAtTime(110, t + 0.06);
  oscGain.gain.setValueAtTime(0, t);
  oscGain.gain.linearRampToValueAtTime(0.3 * vel, t + 0.002);
  oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
  osc.connect(oscGain).connect(dest);
  osc.start(t);
  osc.stop(t + 0.12);
}

function hat(ctx: { createBiquadFilter: () => any; createGain: () => any; }, dest: any, t: number, vel: number, decay: number) {
  const noise = noiseSrc(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = 6000;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.35 * vel, t + 0.001);
  gain.gain.exponentialRampToValueAtTime(0.001, t + decay);
  noise.connect(filter).connect(gain).connect(dest);
  noise.start(t);
  noise.stop(t + decay + 0.02);
}
function playHatC(ctx: any, dest: any, t: any, vel = 1) {
  hat(ctx, dest, t, vel, 0.05);
}
function playHatO(ctx: any, dest: any, t: any, vel = 1) {
  hat(ctx, dest, t, vel, 0.3);
}

// Clap: three quick noise bursts + a longer tail.
function playClap(ctx: { createBiquadFilter: () => any; createGain: () => any; }, dest: any, t: number, vel = 1) {
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 1100;
  filter.Q.value = 0.6;
  const gain = ctx.createGain();
  const peaks = [0, 0.012, 0.024];
  for (const offset of peaks) {
    gain.gain.setValueAtTime(0, t + offset);
    gain.gain.linearRampToValueAtTime(0.5 * vel, t + offset + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.05, t + offset + 0.018);
  }
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
  filter.connect(gain).connect(dest);
  const noise = noiseSrc(ctx);
  noise.connect(filter);
  noise.start(t);
  noise.stop(t + 0.24);
}

// Tom: sine kick at a higher pitch with a slower decay.
function playTom(ctx: { createOscillator: () => any; createGain: () => any; }, dest: any, t: number, vel = 1) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(220, t);
  osc.frequency.exponentialRampToValueAtTime(95, t + 0.25);
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.8 * vel, t + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
  osc.connect(gain).connect(dest);
  osc.start(t);
  osc.stop(t + 0.42);
}

// Cowbell-ish two-osc square pair.
function playPerc(ctx: { createGain: () => any; createOscillator: () => any; }, dest: any, t: number, vel = 1) {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.18 * vel, t + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
  const o1 = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  o1.type = o2.type = "square";
  o1.frequency.value = 800;
  o2.frequency.value = 540;
  o1.connect(gain);
  o2.connect(gain);
  gain.connect(dest);
  o1.start(t);
  o2.start(t);
  o1.stop(t + 0.2);
  o2.stop(t + 0.2);
}

// Ride-cymbal-ish: high-passed noise with a longer tail than open hat.
function playRide(ctx: { createBiquadFilter: () => any; createGain: () => any; }, dest: any, t: number, vel = 1) {
  const noise = noiseSrc(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 5200;
  filter.Q.value = 0.5;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.25 * vel, t + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
  noise.connect(filter).connect(gain).connect(dest);
  noise.start(t);
  noise.stop(t + 0.62);
}

export const VOICES = [
  { id: "kick", label: "KICK", play: playKick },
  { id: "snare", label: "SNARE", play: playSnare },
  { id: "hatc", label: "HAT-C", play: playHatC },
  { id: "hato", label: "HAT-O", play: playHatO },
  { id: "clap", label: "CLAP", play: playClap },
  { id: "tom", label: "TOM", play: playTom },
  { id: "perc", label: "PERC", play: playPerc },
  { id: "ride", label: "RIDE", play: playRide },
];

export function voiceById(id: string) {
  return VOICES.find((v) => v.id === id) || null;
}
