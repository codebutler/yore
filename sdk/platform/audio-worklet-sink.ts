// Platform realization of a queued PCM AudioWorklet sink.

import { ensureAudio } from "./audio.ts";
import { getAudioCtx, getMasterGain, loadWorkletModule } from "./web-audio.ts";

export interface PcmWorkletSink {
  push(bytes: Uint8Array, channels: number, rate?: number): void;
  stop(): void;
}

export interface PcmWorkletSinkOptions {
  readonly workletUrl: string;
  readonly processorName: string;
  readonly onError?: (error: unknown) => void;
}

export function createPcmWorkletSink(options: PcmWorkletSinkOptions): PcmWorkletSink {
  let node: AudioWorkletNode | null = null;
  let initStarted = false;
  let closed = false;
  const isClosed = () => closed;
  let pending: { buffer: ArrayBuffer; channels: number; rate?: number }[] = [];

  const report = (error: unknown): void => {
    options.onError?.(error);
  };

  const post = (buffer: ArrayBuffer, channels: number, rate?: number): void => {
    try {
      node?.port.postMessage({ type: "pcm", buf: buffer, channels, rate }, [buffer]);
    } catch (error) {
      report(error);
    }
  };

  const initialize = async (): Promise<void> => {
    try {
      ensureAudio();
      // Keep initialization deferred by the same microtask as the former await.
      await Promise.resolve();
      const context = getAudioCtx();
      if (!context || closed) return;
      await loadWorkletModule(context, options.workletUrl);
      if (isClosed()) return;
      node = new AudioWorkletNode(context, options.processorName, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.connect(getMasterGain() ?? context.destination);
      for (const message of pending) post(message.buffer, message.channels, message.rate);
      pending = [];
    } catch (error) {
      report(error);
    }
  };

  return {
    push(bytes, channels, rate) {
      if (closed) return;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const buffer = copy.buffer;
      if (!initStarted) {
        initStarted = true;
        void initialize();
      }
      if (node) post(buffer, channels, rate);
      else pending.push({ buffer, channels, rate });
    },
    stop() {
      closed = true;
      pending = [];
      try {
        node?.disconnect();
      } catch {
        // The node may already have been disconnected during teardown.
      }
      node = null;
    },
  };
}
