// Modem sounds for the dial-up modal. Pure Web Audio — no library, no
// audio files (issue #104). The signal is synthesized sample-by-sample in
// the browser-free DSP module (./modem-dsp.js) and played here through the
// desktop master gain so the volume slider + mute apply. Best-effort: any
// failure silently no-ops and never blocks the connection state machine.
//
// dialTones     — DTMF dial of 867-5309 (~1.1s). Fired when "Dialing…"
//                 appears.
// modemScreech  — the handshake (~2.85s): ANSam answer tone → V.8 FSK
//                 warble → V.34 picket-fence probe → QAM data carrier,
//                 over a faint line-hiss bed. Fired when "Connecting…"
//                 appears.
// connectChime  — rising arpeggio when online.
// hangupTone    — low blip on disconnect.

import { ensureAudio, getAudioCtx, getMasterGain } from "../audio.js";
import {
  renderDial,
  renderHandshake,
  renderConnect,
  renderHangup,
  DIAL_SECONDS,
  HANDSHAKE_SECONDS,
} from "./modem-dsp.js";

// Durations exported so the network state machine can pace its dialog
// against the audio (it fires dialTones()/modemScreech() on phase
// transitions and floors each phase to the corresponding constant).
export const DIAL_DURATION_MS = Math.round(DIAL_SECONDS * 1000);
export const DIAL_BEAT_MS = 450;
export const HANDSHAKE_DURATION_MS = Math.round(HANDSHAKE_SECONDS * 1000);

// Cache rendered buffers per AudioContext so repeated connects don't
// re-run the DSP. Keyed by the render fn since each produces one buffer.
const bufferCache = new WeakMap(); // ctx -> Map<renderFn, AudioBuffer>

async function ensureCtx() {
  try {
    ensureAudio();
    const ctx = getAudioCtx();
    if (!ctx) return null;
    // Autoplay policy: resume if the user gesture that triggered the
    // connect already unlocked audio elsewhere; harmless if already running.
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {}
    }
    return ctx;
  } catch (e) {
    console.warn("[network-sounds] audio unavailable — modem sounds disabled.", e);
    return null;
  }
}

function getBuffer(ctx, renderFn) {
  let perCtx = bufferCache.get(ctx);
  if (!perCtx) {
    perCtx = new Map();
    bufferCache.set(ctx, perCtx);
  }
  let buf = perCtx.get(renderFn);
  if (!buf) {
    const samples = renderFn(ctx.sampleRate);
    buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buf.copyToChannel(samples, 0);
    perCtx.set(renderFn, buf);
  }
  return buf;
}

async function play(renderFn, gain = 0.9) {
  const ctx = await ensureCtx();
  if (!ctx) return;
  const master = getMasterGain();
  if (!master) return;
  try {
    const src = ctx.createBufferSource();
    src.buffer = getBuffer(ctx, renderFn);
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g).connect(master);
    src.start();
    src.onended = () => {
      try {
        src.disconnect();
        g.disconnect();
      } catch {}
    };
  } catch (e) {
    console.warn("[network-sounds] playback failed", e);
  }
}

export function dialTones() {
  return play(renderDial, 0.9);
}

export function modemScreech() {
  return play(renderHandshake, 0.85);
}

export function connectChime() {
  return play(renderConnect, 0.9);
}

export function hangupTone() {
  return play(renderHangup, 0.9);
}
