// Portable audio operations. The selected native output owns PCM playback;
// an explicitly bound graph host supplies the browser/graph-worker operations.
import { audioHost } from "./audio-host.ts";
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
      if (sample === undefined) throw new RangeError(`Tone sample ${i} is missing`);
      data[i] = Math.max(-1, Math.min(1, sample * gain));
    }
    if (!data.length) return;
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
export function createPcmPlayer() {
  return audioHost()?.createPlayer() ?? graphHost().createPlayer();
}
export function createPcmStream(): PcmStream {
  return audioHost()?.createPlayer() ?? graphHost().createStream();
}
export function createMixBus(): AudioMixBus {
  return graphHost().createMixBus();
}
export function createDacToneBus(): DacToneBus {
  return graphHost().createDacToneBus();
}
export function loadSharedWorkletModule(url: string): Promise<void> {
  return graphHost().loadSharedWorkletModule(url);
}
