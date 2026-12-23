// Retro's consoles are the system's own libretro cores.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { retroEngine } from "../../../../sdk/lib/retro/internal/engine.ts";
import { startEngine } from "../../../../sdk/platform/native/linux/engine/process.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { linuxYoreFolders } from "../folders.ts";

const bindRetro = (): (() => void) =>
  retroEngine.bind(async () => {
    const { linuxRetro } = await import("../../../../sdk/lib/retro/internal/linux-session.ts");
    const data = linuxYoreFolders(xdgFolders(process.env, homedir())).appData;
    const system = join(data, "retro", "system");
    mkdirSync(system, { recursive: true });
    return linuxRetro({
      start: startEngine,
      engines: join(dirname(process.execPath), "engines"),
      system,
    });
  });
export default bindRetro;
