import type { SoundSink } from "../../../../vendor/unkernel/dist/web.mjs";
import { unkernelLog } from "./debug.ts";

type Packet = { pcm: Uint8Array; channels: number; rate: number } | { stop: true };

const FORMAT_NAMES: Record<number, string> = { 1: "U8 (sent as S16_LE)", 2: "S16_LE" };

export function soundSinkOverPort(
  port: MessagePort,
  // `[linux-unkernel-sound]` in the worker: each format the guest opens.
  log = unkernelLog("sound", false),
): SoundSink {
  let last = "";
  return {
    onChunk({ format, data }) {
      if (log.enabled) {
        const name = `${FORMAT_NAMES[format.format] ?? "format " + String(format.format)} ${String(format.channels)}ch ${String(format.rate)}Hz`;
        if (name !== last) log("guest format", name);
        last = name;
      }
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
  // `[linux-unkernel-sound]`: each new stream format, and each stop.
  log = unkernelLog("sound"),
) {
  let format = "";
  port.onmessage = ({ data }: MessageEvent<Packet>) => {
    if ("stop" in data) {
      if (format) log("stop", format);
      format = "";
      sink.onStop(0);
    } else {
      const next = `${String(data.channels)}ch ${String(data.rate)}Hz`;
      if (next !== format) log("format", next);
      format = next;
      sink.onPcm(0, data.pcm, { channels: data.channels, rate: data.rate });
    }
  };
  port.onmessageerror = () => {
    console.warn("[linux] sound port messageerror");
    sink.onStop(0);
  };
  return () => {
    port.close();
  };
}
