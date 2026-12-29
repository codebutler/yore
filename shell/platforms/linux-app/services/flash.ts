// Flash movies are played by Ruffle, in a program of its own beside the shared Bun.
import { dirname, join } from "node:path";
import { flashEngine } from "../../../../sdk/lib/flash/internal/engine.ts";
import { startEngine } from "../../../../sdk/platform/native/linux/engine/process.ts";

const bindFlash = (): (() => void) =>
  flashEngine.bind(async () => {
    const { linuxFlash } = await import("../../../../sdk/lib/flash/internal/linux-session.ts");
    return linuxFlash({ start: startEngine, engines: join(dirname(process.execPath), "engines") });
  });
export default bindFlash;
