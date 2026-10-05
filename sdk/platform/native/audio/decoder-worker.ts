import { openAudioDecoder } from "./decoder.ts";
const scope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(value: unknown, transfer?: Transferable[]): void;
};
let decoder: ReturnType<typeof openAudioDecoder> | null = null;
scope.onmessage = ({ data }) => {
  try {
    let result: unknown;
    let transfer: Transferable[] = [];
    if (data.operation === "open") {
      if (decoder) throw new Error("Audio decoder already open");
      decoder = openAudioDecoder(new Uint8Array(data.bytes));
      result = {
        sampleRate: decoder.sampleRate,
        channels: decoder.channels,
        duration: decoder.duration,
      };
    } else if (data.operation === "close") {
      const current = decoder;
      decoder = null;
      current?.close();
    } else {
      if (!decoder) throw new Error("Audio decoder unavailable");
      if (data.operation === "read") {
        const channels = decoder.read(data.frames);
        result = channels;
        transfer = channels.map((channel) => channel.buffer);
      } else if (data.operation === "seek") decoder.seek(data.seconds);
      else throw new Error("Unknown decoder operation");
    }
    scope.postMessage({ id: data.id, result }, transfer);
  } catch (error) {
    scope.postMessage({
      id: data.id,
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }
};
