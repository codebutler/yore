import { requiredValue as checkedInvariant } from "./required-value.ts";
// Platform realization of the classic worker-to-host PCM protocol. The
// shared PCM player picks Web Audio in a browser or the bound native output.
import { createPcmPlayer } from "./audio.ts";

interface OpenMessage {
  readonly type: "open";
  readonly freq?: unknown;
  readonly format?: unknown;
  readonly channels?: unknown;
}

interface PcmMessage {
  readonly type: "pcm";
  readonly bytes: Uint8Array;
}

type StreamedPcmMessage = OpenMessage | PcmMessage;

export interface StreamedPcmBridge {
  readonly port: MessagePort;
  stop(): void;
}

function isMessage(value: unknown): value is StreamedPcmMessage {
  if (value === null || typeof value !== "object" || !("type" in value)) return false;
  if (value.type === "open") return true;
  return value.type === "pcm" && "bytes" in value && value.bytes instanceof Uint8Array;
}

/** Decode interleaved unsigned 8-bit or signed little-endian 16-bit PCM. */
export function decodeStreamedPcm(
  bytes: Uint8Array,
  bits: 8 | 16,
  channelCount: number,
): Float32Array<ArrayBuffer>[] {
  if (!Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > 8)
    throw new Error("Invalid PCM channel count");
  const bytesPerSample = bits === 16 ? 2 : 1;
  const frames = Math.floor(bytes.length / (bytesPerSample * channelCount));
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
  if (bits === 16) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let frame = 0; frame < frames; frame++)
      for (let channel = 0; channel < channelCount; channel++)
        checkedInvariant(channels[channel], "required channels[channel]")[frame] =
          view.getInt16((frame * channelCount + channel) * 2, true) / 32768;
  } else {
    for (let frame = 0; frame < frames; frame++)
      for (let channel = 0; channel < channelCount; channel++)
        checkedInvariant(channels[channel], "required channels[channel]")[frame] =
          (checkedInvariant(
            bytes[frame * channelCount + channel],
            "required bytes[frame * channelCount + channel]",
          ) -
            128) /
          128;
  }
  return channels;
}

export function createStreamedPcmBridge(): StreamedPcmBridge {
  const channel = new MessageChannel();
  const player = createPcmPlayer();
  let sampleRate = 22255;
  let sampleBits: 8 | 16 = 8;
  let channels = 1;
  let closed = false;

  channel.port2.onmessage = (event) => {
    if (closed || !isMessage(event.data)) return;
    const message = event.data;
    if (message.type === "open") {
      if (
        typeof message.freq === "number" &&
        message.freq &&
        Number.isSafeInteger(message.freq) &&
        message.freq > 0
      )
        sampleRate = message.freq;
      if (message.format === 16 || message.format === 8) sampleBits = message.format;
      if (
        typeof message.channels === "number" &&
        message.channels &&
        Number.isSafeInteger(message.channels) &&
        message.channels <= 8
      )
        channels = message.channels;
      return;
    }
    if (!message.bytes.length) return;
    try {
      const pcm = decodeStreamedPcm(message.bytes, sampleBits, channels);
      if (pcm[0]?.length) player.play(sampleRate, pcm);
    } catch {
      // The output may be unavailable or temporarily blocked.
    }
  };

  return {
    port: channel.port1,
    stop() {
      if (closed) return;
      closed = true;
      channel.port1.close();
      channel.port2.close();
      player.close();
    },
  };
}
