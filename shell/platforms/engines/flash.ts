// Flash as the browser runs WebAssembly, for every platform but Linux.
import { flashEngine } from "../../../sdk/lib/flash/internal/engine.ts";

const bindFlash = (): (() => void) =>
  flashEngine.bind(() =>
    import("../../../sdk/lib/flash/internal/web-session.ts").then((module) => module.webFlash),
  );
export default bindFlash;
