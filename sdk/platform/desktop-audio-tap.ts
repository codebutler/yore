/** Platform-neutral PCM audio tap for Remote Desktop audio forwarding.
 *  Zero-overhead when no subscriber is attached; converts Float32 planar PCM
 *  into bounded interleaved Int16 chunks only when at least one listener is
 *  registered. No DOM or Web Audio dependency. */

export const DESKTOP_AUDIO_MIN_RATE = 8000;
export const DESKTOP_AUDIO_MAX_RATE = 48000;
export const DESKTOP_AUDIO_MAX_FRAMES = 4096;

export interface DesktopAudioFrame {
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly frames: number;
  /** Interleaved 16-bit signed little-endian PCM (`frames * channels` samples). */
  readonly pcm16: Int16Array;
}

type AudioTapListener = (frame: DesktopAudioFrame) => void;

const listeners = new Set<AudioTapListener>();

export function hasDesktopAudioTapSubscribers(): boolean {
  return listeners.size > 0;
}

export function subscribeDesktopAudioTap(listener: AudioTapListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function clampSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

/** Splits arbitrary planar Float32 audio into bounded interleaved Int16 frames. */
export function float32ToPcm16(
  channels: readonly Float32Array[],
  sampleRate: number,
): DesktopAudioFrame[] {
  const rate = Math.round(sampleRate);
  if (
    !Number.isSafeInteger(rate) ||
    rate < DESKTOP_AUDIO_MIN_RATE ||
    rate > DESKTOP_AUDIO_MAX_RATE ||
    channels.length === 0
  )
    return [];
  const left = channels[0];
  if (!left || left.length === 0) return [];
  const channelCount: 1 | 2 = channels.length >= 2 ? 2 : 1;
  const right = channelCount === 2 ? channels[1] : undefined;
  const totalFrames = right ? Math.min(left.length, right.length) : left.length;
  if (totalFrames <= 0) return [];

  const result: DesktopAudioFrame[] = [];
  for (let offset = 0; offset < totalFrames; offset += DESKTOP_AUDIO_MAX_FRAMES) {
    const frames = Math.min(DESKTOP_AUDIO_MAX_FRAMES, totalFrames - offset);
    const pcm16 = new Int16Array(frames * channelCount);
    if (channelCount === 1) {
      for (let i = 0; i < frames; i++) pcm16[i] = clampSample(left[offset + i] ?? 0);
    } else {
      const r = right ?? left;
      for (let i = 0; i < frames; i++) {
        pcm16[i * 2] = clampSample(left[offset + i] ?? 0);
        pcm16[i * 2 + 1] = clampSample(r[offset + i] ?? 0);
      }
    }
    result.push({ sampleRate: rate, channels: channelCount, frames, pcm16 });
  }
  return result;
}

/** Decodes interleaved Int16 little-endian PCM bytes into planar Float32 channels. */
export function pcm16BytesToFloat32(
  bytes: Uint8Array,
  channels: 1 | 2,
  frames: number,
): Float32Array<ArrayBuffer>[] | null {
  if (
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    frames > DESKTOP_AUDIO_MAX_FRAMES ||
    bytes.byteLength !== frames * channels * 2
  )
    return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (channels === 1) {
    const mono = new Float32Array(new ArrayBuffer(frames * 4));
    for (let i = 0; i < frames; i++) mono[i] = view.getInt16(i * 2, true) / 32768;
    return [mono];
  }
  const left = new Float32Array(new ArrayBuffer(frames * 4));
  const right = new Float32Array(new ArrayBuffer(frames * 4));
  for (let i = 0; i < frames; i++) {
    left[i] = view.getInt16(i * 4, true) / 32768;
    right[i] = view.getInt16(i * 4 + 2, true) / 32768;
  }
  return [left, right];
}

/** Converts a DesktopAudioFrame's Int16 samples into little-endian bytes for transport. */
export function pcm16ToBytes(pcm16: Int16Array): Uint8Array {
  const bytes = new Uint8Array(pcm16.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm16.length; i++) view.setInt16(i * 2, pcm16[i] ?? 0, true);
  return bytes;
}

/** Emits planar Float32 audio to any subscribed Remote Desktop audio taps. */
export function emitDesktopAudioPcm(sampleRate: number, channels: readonly Float32Array[]): void {
  if (listeners.size === 0) return;
  const chunks = float32ToPcm16(channels, sampleRate);
  for (const chunk of chunks) {
    for (const listener of listeners) {
      try {
        listener(chunk);
      } catch (error) {
        console.warn("[remote-desktop] audio tap listener failed", error);
      }
    }
  }
}
