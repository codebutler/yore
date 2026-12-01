import type { SoundSink } from "../../../../vendor/unkernel/dist/web.mjs";

type Packet = { pcm: Uint8Array; channels: number; rate: number } | { stop: true };

export function soundSinkOverPort(port: MessagePort): SoundSink {
  return {
    onChunk({ format, data }) {
      // The SDK owns each delivered chunk independently of the Wasm heap.
      const pcm =
        format.format === 1
          ? new Uint8Array(Int16Array.from(data, (byte) => (byte - 128) * 256).buffer)
          : data.buffer instanceof ArrayBuffer
            ? data
            : data.slice();
      port.postMessage({ pcm, channels: format.channels, rate: format.rate }, [
        pcm.buffer as ArrayBuffer,
      ]);
    },
    onState(_state, event) {
      if (event === "stop" || event === "close") port.postMessage({ stop: true });
    },
  };
}

export function servePcmOverPort(
  port: MessagePort,
  sink: {
    onPcm(id: number, pcm: Uint8Array, params: { channels: number; rate: number }): void;
    onStop(id: number): void;
  },
) {
  port.onmessage = ({ data }: MessageEvent<Packet>) => {
    if ("stop" in data) sink.onStop(0);
    else sink.onPcm(0, data.pcm, { channels: data.channels, rate: data.rate });
  };
  return () => {
    port.close();
  };
}
