// DOOM as WebAssembly, for every platform but Linux.
import { doomEngine } from "../../../sdk/lib/doom/internal/engine.ts";

const bindDoom = (): (() => void) =>
  doomEngine.bind(() =>
    import("../../../sdk/lib/doom/internal/web-session.ts").then((module) => module.webDoom),
  );
export default bindDoom;
