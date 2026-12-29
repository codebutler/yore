// Retro's cores as WebAssembly, for every platform but Linux.
import { retroEngine } from "../../../sdk/lib/retro/internal/engine.ts";

const bindRetro = (): (() => void) =>
  retroEngine.bind(() =>
    import("../../../sdk/lib/retro/internal/web-session.ts").then((module) => module.webRetro),
  );
export default bindRetro;
