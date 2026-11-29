import { parentPort } from "node:worker_threads";
import { createRequire } from "node:module";
import { z } from "zod";
import { admitNativeHostAddon } from "./native-host-addon.mjs";
const port = parentPort;
if (!port) throw new Error("Lifecycle worker requires a worker parent port");

port.once(
  "message",
  /** @param {unknown} message */ (message) => {
    const { addonPath } = z.object({ addonPath: z.string() }).parse(message);
    const addon = admitNativeHostAddon(createRequire(import.meta.url)(addonPath));
    let result;
    try {
      addon.createWindow({ title: "Worker creation must fail", width: 240, height: 180 });
      result = { rejected: false };
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      result = {
        rejected: true,
        code,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    port.postMessage(result);
  },
);
