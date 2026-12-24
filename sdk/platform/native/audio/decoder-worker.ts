import type {
  AudioDecoderReply,
  AudioDecoderRequest,
  NativeAudioDecoder,
} from "./decoder-protocol.ts";
import { openAudioDecoder as openWithAudioToolbox } from "./decoder.ts";
import { openAudioDecoder as openWithFFmpeg, openAudioFileDecoder } from "./decoder-linux.ts";

const openAudioDecoder = process.platform === "linux" ? openWithFFmpeg : openWithAudioToolbox;
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<AudioDecoderRequest>) => void) | null;
  postMessage(value: AudioDecoderReply, transfer?: Transferable[]): void;
};
let decoder: NativeAudioDecoder | null = null;
scope.onmessage = ({ data }) => {
  try {
    let result: AudioDecoderReply["result"];
    let transfer: Transferable[] = [];
    if (data.operation === "open") {
      if (decoder) throw new Error("Audio decoder already open");
      decoder =
        "file" in data
          ? openAudioFileDecoder(data.file)
          : openAudioDecoder(new Uint8Array(data.bytes));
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
      switch (data.operation) {
        case "read": {
          const channels = decoder.read(data.frames);
          result = channels;
          transfer = channels.map((channel) => channel.buffer);
          break;
        }
        case "seek":
          decoder.seek(data.seconds);
          break;
        default:
          throw new Error("Unknown decoder operation");
      }
    }
    scope.postMessage({ id: data.id, result }, transfer);
  } catch (error) {
    scope.postMessage({
      id: data.id,
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }
};
