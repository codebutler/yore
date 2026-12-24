// DOOM is a program of its own, installed beside the shared Bun.
import { mkdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { doomEngine } from "../../../../sdk/lib/doom/internal/engine.ts";
import { startEngine } from "../../../../sdk/platform/native/linux/engine/process.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { linuxYoreFolders } from "../folders.ts";

const bindDoom = (): (() => void) =>
  doomEngine.bind(async () => {
    const { linuxDoom } = await import("../../../../sdk/lib/doom/internal/linux-session.ts");
    const engines = join(dirname(process.execPath), "engines");
    const saves = join(linuxYoreFolders(xdgFolders(process.env, homedir())).appData, "doom");
    mkdirSync(saves, { recursive: true });
    return linuxDoom({
      start: startEngine,
      engines,
      saves,
      shareware: () => readFile(join(engines, "doom1.wad")),
      async lend(files) {
        const folder = await mkdtemp(join(tmpdir(), "yore-doom-"));
        for (const { name, bytes } of files) await writeFile(join(folder, name), bytes);
        return { folder, release: () => rm(folder, { recursive: true, force: true }) };
      },
    });
  });
export default bindDoom;
