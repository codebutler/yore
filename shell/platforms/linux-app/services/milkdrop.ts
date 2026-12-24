// MilkDrop is drawn by projectM, in a program of its own beside the shared Bun.
import { dirname, join } from "node:path";
import { milkdropEngine } from "../../../../sdk/lib/milkdrop/internal/engine.ts";
import { startEngine } from "../../../../sdk/platform/native/linux/engine/process.ts";

const bindMilkdrop = (): (() => void) =>
  milkdropEngine.bind(async () => {
    const { linuxMilkdrop } =
      await import("../../../../sdk/lib/milkdrop/internal/linux-session.ts");
    return linuxMilkdrop({
      start: startEngine,
      engines: join(dirname(process.execPath), "engines"),
    });
  });
export default bindMilkdrop;
