// MilkDrop as the browser runs WebAssembly, for every platform but Linux.
import { milkdropEngine } from "../../../sdk/lib/milkdrop/internal/engine.ts";

const bindMilkdrop = (): (() => void) =>
  milkdropEngine.bind(() =>
    import("../../../sdk/lib/milkdrop/internal/web-session.ts").then(
      (module) => module.webMilkdrop,
    ),
  );
export default bindMilkdrop;
