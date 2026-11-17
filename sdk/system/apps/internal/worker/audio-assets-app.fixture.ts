import { readAudioAsset } from "../../../../platform/audio-assets.ts";

export function create() {
  let failQuit = false;
  return {
    show() {},
    hide() {},
    isVisible: () => false,
    onQuit() {
      if (failQuit) throw new Error("audio asset fixture quit failed");
    },
    throwOnQuit() {
      failQuit = true;
    },
    bytes: async () => [
      ...new Uint8Array(await readAudioAsset("data:application/octet-stream;base64,AID/")),
    ],
    request: async (url: string) => {
      const result: unknown = JSON.parse(
        new TextDecoder().decode(
          await readAudioAsset(
            new Request(url, {
              method: "POST",
              headers: { "x-audio": "worker" },
              body: "worker audio body",
            }),
          ),
        ),
      );
      return result;
    },
    refusal: async () => {
      try {
        await readAudioAsset("data:,closed");
        return "read succeeded";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
  };
}
