// Platform realization of the classic worker-to-main-thread PCM protocol.

import { ensureAudio, getAudioCtx, getMasterGain } from "./audio.ts";

interface OpenMessage {
  readonly type: "open";
  readonly freq?: number;
  readonly format?: 8 | 16;
  readonly channels?: number;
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

function isMessage(value: MessageEvent["data"]): value is StreamedPcmMessage {
  if (value === null || typeof value !== "object") return false;
  if (value.type === "open") return true;
  return value.type === "pcm" && value.bytes instanceof Uint8Array;
}

export function createStreamedPcmBridge(): StreamedPcmBridge {
  const channel = new MessageChannel();
  let sampleRate = 22255;
  let sampleBits: 8 | 16 = 8;
  let channels = 1;
  let nextTime = 0;
  let closed = false;

  channel.port2.onmessage = async (event) => {
    if (closed || !isMessage(event.data)) return;
    const message = event.data;
    if (message.type === "open") {
      if (message.freq) sampleRate = message.freq;
      if (message.format === 16 || message.format === 8) sampleBits = message.format;
      if (message.channels && message.channels >= 1) channels = message.channels | 0;
      return;
    }
    if (!message.bytes.length) return;

    try {
      ensureAudio();
      if (closed) return;
      const context = getAudioCtx();
      if (!context) return;
      const bytes = message.bytes;
      let frames = 0;
      const buffer =
        sampleBits === 16
          ? (() => {
              const bytesPerFrame = 2 * channels;
              frames = Math.floor(bytes.length / bytesPerFrame);
              const audioBuffer = context.createBuffer(channels, frames, sampleRate);
              const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
              for (let channelIndex = 0; channelIndex < channels; channelIndex++) {
                const data = audioBuffer.getChannelData(channelIndex);
                for (let frame = 0; frame < frames; frame++) {
                  data[frame] = view.getInt16((frame * channels + channelIndex) * 2, true) / 32768;
                }
              }
              return audioBuffer;
            })()
          : (() => {
              frames = bytes.length;
              const audioBuffer = context.createBuffer(1, frames, sampleRate);
              const data = audioBuffer.getChannelData(0);
              for (let frame = 0; frame < frames; frame++)
                data[frame] = (bytes[frame]! - 128) / 128;
              return audioBuffer;
            })();
      if (!frames) return;

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(getMasterGain() ?? context.destination);
      const now = context.currentTime;
      if (nextTime < now + 0.01) nextTime = now + 0.02;
      source.start(nextTime);
      nextTime += buffer.duration;
    } catch {
      // Audio may be unavailable or temporarily blocked.
    }
  };

  return {
    port: channel.port1,
    stop() {
      closed = true;
      channel.port1.close();
      channel.port2.close();
    },
  };
}
