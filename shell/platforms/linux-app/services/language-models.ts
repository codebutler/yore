// What runs language models for an app: a server of its own for the installed
// ones, and the user's Ollama when there is one.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { bindLanguageModelHost } from "../../../../sdk/platform/language-models.ts";
import { linuxLanguageModels } from "../../../../sdk/platform/native/linux/language-models/host.ts";
import { readComputer } from "../../../../sdk/platform/native/linux/language-models/memory.ts";
import {
  createOllama,
  ollamaAddress,
} from "../../../../sdk/platform/native/linux/language-models/ollama.ts";
import {
  notShutIn,
  startModelServer,
} from "../../../../sdk/platform/native/linux/language-models/server.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";
import { packageFilePath, packageFilesFolder } from "../package-folder.ts";

const bindModels: SingleAppBinding = () =>
  bindSeam("bindLanguageModelHost", () => {
    const address = ollamaAddress(process.env["OLLAMA_HOST"]);
    const lib = dirname(process.execPath);
    let asked: Promise<string | null> | null = null;
    return bindLanguageModelHost(
      linuxLanguageModels({
        computer: () =>
          readComputer(
            readFileSync("/proc/meminfo", "utf8"),
            readFileSync("/proc/cpuinfo", "utf8"),
          ),
        fileOf: (model) => packageFilePath(packageFilesFolder(), "models", model.file),
        start(options) {
          const { runtime } = xdgFolders(process.env, homedir());
          if (!runtime) throw new Error("there is no session folder to run it in");
          return startModelServer({ ...options, runtime, lib });
        },
        // Of the kernel, which stays the same.
        notShutIn: () => (asked ??= notShutIn(lib)),
        ollama: address ? createOllama(address) : null,
      }),
    );
  });
export default bindModels;
