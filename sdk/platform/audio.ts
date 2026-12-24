// Portable audio operations. The selected native output owns PCM playback;
// an explicitly bound graph host supplies the browser/graph-worker operations.
import {
  audioHost,
  NoSoundOutputError,
  SoundQueueFullError,
  type PcmOutput,
} from "./audio-host.ts";
import { emitDesktopAudioPcm, hasDesktopAudioTapSubscribers } from "./desktop-audio-tap.ts";
import {
  renderTone,
  toneDuration,
  type SystemToneOptions,
  type ToneRenderOptions,
} from "./tone-renderer.ts";
import type {
  AudioGraphHost,
  AudioMixBus,
  DacToneBus,
  PcmStream,
  SoundPlayback,
  EncodedSoundOptions,
} from "./audio-graph-host.ts";
export type { SystemToneOptions, SystemToneFilter, NoiseColor } from "./tone-renderer.ts";
export type {
  AudioGraphHost,
  AudioMixBus,
  DacToneBus,
  PcmStream,
  SoundPlayback,
} from "./audio-graph-host.ts";

let graph: AudioGraphHost | null = null;
// Policy may arrive before either output exists. Remember it for lazy creation
// and for a graph bound after the volume service has initialized.
let masterGainValue = 1;

export function bindAudioGraphHost(host: AudioGraphHost): () => void {
  if (graph) throw new Error("Audio graph host is already bound");
  host.setGain(masterGainValue);
  graph = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (graph === host) graph = null;
  };
}
function graphHost(): AudioGraphHost {
  if (!graph) throw new Error("Audio graph host is not bound");
  return graph;
}

/** All hosts consume the same bounded PCM synthesis. */
export function playSystemTone(options: SystemToneOptions): void {
  playSynthTone(options);
}

/** Platform effects can supply their authored envelope without owning a graph. */
export function playSynthTone(
  options: ToneRenderOptions,
  outputGain: () => number = () => 1,
): void {
  try {
    ensureAudio();
    const now = audioNow();
    const at = Math.max(now, options.at ?? now + Math.max(0, options.delay ?? 0));
    if (!Number.isFinite(at) || toneDuration(options) + at - now > 30)
      throw new RangeError("System tone exceeds thirty seconds");
    const sampleRate = audioSampleRate();
    // Scheduling belongs to the output. Do not synthesize leading silence in
    // the browser, or move the requested start by the time spent rendering.
    const data = renderTone({ ...options, at: undefined, delay: undefined }, sampleRate);
    const gain = outputGain();
    if (!Number.isFinite(gain) || gain < 0 || gain > 1) throw new RangeError("Invalid effect gain");
    // Normalize before either host sees the clip: resonant filters can exceed
    // full scale, and native PCM clamps before its consumption-time master gain.
    for (let i = 0; i < data.length; i++) {
      const sample = data[i];
      if (sample === undefined) throw new RangeError(`Tone sample ${String(i)} is missing`);
      data[i] = Math.max(-1, Math.min(1, sample * gain));
    }
    if (!data.length) return;
    if (hasDesktopAudioTapSubscribers()) emitDesktopAudioPcm(sampleRate, [data]);
    const host = audioHost();
    if (host) host.playPcm({ sampleRate, data, at });
    else graphHost().playPcm({ sampleRate, data, at });
  } catch {
    // One-shot effects are best effort, including unavailable native devices.
  }
}

/** Decode and play encoded audio through the bound graph implementation. */
export async function playEncodedSound(
  bytes: Uint8Array,
  options: EncodedSoundOptions = {},
): Promise<SoundPlayback> {
  ensureAudio();
  return graphHost().playEncoded(bytes, options);
}
/** Apply policy now and retain it for the next lazy output/graph creation. */
export function setMasterGainValue(value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 1)
    throw new RangeError("Invalid master gain");
  audioHost()?.setGain(value);
  masterGainValue = value;
  graph?.setGain(value);
}
export function ensureAudio(): void {
  const host = audioHost();
  if (host) {
    host.setGain(masterGainValue);
    host.ensure();
  } else graphHost().ensure();
}
export function audioState(): "suspended" | "running" | "closed" | "interrupted" | null {
  const host = audioHost();
  return host ? host.state : (graph?.state() ?? null);
}
export function primeAudioForGesture(): boolean {
  if (audioHost()) {
    ensureAudio();
    return true;
  }
  return graph?.prime() ?? false;
}
export async function resumeAudio(): Promise<void> {
  if (audioHost()) ensureAudio();
  else await graph?.resume();
}
export function hasAnalysers(): boolean {
  const host = audioHost();
  return host ? host.state !== "closed" && !!host.analysis : (graph?.hasAnalysers() ?? false);
}
export function readFrequencyData(): Uint8Array | null {
  const host = audioHost();
  return host
    ? host.state !== "closed"
      ? (host.analysis?.frequency() ?? null)
      : null
    : (graph?.frequency() ?? null);
}
export function readWaveData(): Uint8Array | null {
  const host = audioHost();
  return host
    ? host.state !== "closed"
      ? (host.analysis?.wave() ?? null)
      : null
    : (graph?.wave() ?? null);
}
/** Hears, once, that there is something to play on, after a sound found nothing.
 *  The answer stops waiting. A browser always has its output. */
export function whenSoundOutput(listener: () => void): () => void {
  return audioHost()?.whenOutput(listener) ?? (() => {});
}
export function audioNow(): number {
  return audioHost()?.time ?? graph?.now() ?? 0;
}
export function audioSampleRate(): number {
  return audioHost()?.sampleRate ?? graph?.sampleRate() ?? 0;
}
export function audioOutputLatencySec(): number {
  return graph?.outputLatency() ?? 0;
}
export function workletLatencySec(): number {
  return graph?.workletLatency() ?? 0;
}
// An engine may own its audio bridge before it has produced any sound. Keep
// that construction inert; an actual play still requires a real graph host.
function lazyGraphOutput(stream: boolean, tap = true): PcmOutput {
  const selected = graph;
  let output: PcmOutput | null = null;
  let closed = false;
  return {
    play(sampleRate, channels) {
      if (closed && !stream) throw new Error("PCM output closed");
      if (!output) {
        const host = selected ?? graphHost();
        output = stream ? host.createStream() : host.createPlayer();
      }
      closed = false;
      if (tap && hasDesktopAudioTapSubscribers()) emitDesktopAudioPcm(sampleRate, channels);
      output.play(sampleRate, channels);
    },
    close() {
      if (closed) return;
      closed = true;
      output?.close();
    },
  };
}
/** What an engine plays on a native output. A computer may have none, or get one
 *  later: a block that nothing can play is dropped, and so is one that comes
 *  while the output still has all it holds. A closed output or a wrong format
 *  still throws. */
function nativePcmOutput(target: PcmOutput, tap = true): PcmOutput {
  return {
    play(sampleRate, channels) {
      if (tap && hasDesktopAudioTapSubscribers()) emitDesktopAudioPcm(sampleRate, channels);
      try {
        target.play(sampleRate, channels);
      } catch (error) {
        if (!(error instanceof NoSoundOutputError || error instanceof SoundQueueFullError))
          throw error;
      }
    },
    ...(target.queuedFrames ? { queuedFrames: () => target.queuedFrames?.() ?? 0 } : {}),
    close() {
      target.close();
    },
  };
}
export function createPcmPlayer(): PcmOutput {
  const native = audioHost()?.createPlayer();
  return native ? nativePcmOutput(native) : lazyGraphOutput(false);
}
export function createPcmStream(): PcmStream {
  const native = audioHost()?.createPlayer();
  return native ? nativePcmOutput(native) : lazyGraphOutput(true);
}
/** A PCM stream that bypasses the desktop audio tap (used by Remote Desktop
 *  viewer playback so received remote audio never feeds back into a tap). */
export function createUntappedPcmStream(): PcmStream {
  const native = audioHost()?.createPlayer();
  return native ? nativePcmOutput(native, false) : lazyGraphOutput(true, false);
}
export function createMixBus(): AudioMixBus {
  const selected = graph;
  let bus: AudioMixBus | null = null;
  const get = () => (bus ??= (selected ?? graphHost()).createMixBus());
  return {
    now: () => get().now(),
    scheduleMultiChannel: (channels, sampleRate, at) => {
      if (hasDesktopAudioTapSubscribers()) emitDesktopAudioPcm(sampleRate, channels);
      return get().scheduleMultiChannel(channels, sampleRate, at);
    },
    destroy: () => bus?.destroy(),
  };
}
export function createDacToneBus(): DacToneBus {
  const selected = graph;
  let bus: DacToneBus | null = null;
  const get = () => (bus ??= (selected ?? graphHost()).createDacToneBus());
  const current = () => selected ?? graph;
  return {
    now: () => {
      if (bus) return bus.now();
      const host = current();
      return host && host.state() !== null ? host.now() : null;
    },
    prime: () => get().prime(),
    scheduleStereo: (left, right, rate, at, ended) => {
      if (hasDesktopAudioTapSubscribers()) emitDesktopAudioPcm(rate, [left, right]);
      return get().scheduleStereo(left, right, rate, at, ended);
    },
    dropFuture: () =>
      bus?.dropFuture() ?? { dropped: 0, total: 0, keepEndSeconds: current()?.now() ?? 0 },
    setTone: (frequency, gain) => {
      if (gain <= 0 && !bus) return;
      get().setTone(frequency, gain);
    },
    destroy: () => bus?.destroy(),
  };
}
export function loadSharedWorkletModule(url: string): Promise<void> {
  return graphHost().loadSharedWorkletModule(url);
}
