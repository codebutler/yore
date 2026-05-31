import * as pcui from "/js/lib/pc-ui/index.ts";
import * as jsxRuntime from "/js/lib/pc-ui/jsx-runtime.ts";

// The require-resolution map the app Compartment sees. Specifier → a host
// module namespace. Host-instantiated: the compartment shares the host's ONE
// pc-ui (and jsx-runtime) instance, so Solid + emotion stay host-realm and all
// reactivity is created host-side (Phase 0 spike gate B). The compartment's
// CJS code calls `require(spec)` (supplied by sandbox-host) which reads this.
//
// The jsx-runtime entry is needed because sucrase's automatic JSX runtime
// rewrites `<Box/>` to `require("/js/lib/pc-ui/jsx-runtime").jsx(...)`.
export function buildModuleMap(): Record<string, object> {
  return {
    "pc-ui": pcui,
    "/js/lib/pc-ui/jsx-runtime": jsxRuntime,
    // No-op pc-os/* entry to exercise a pc-os specifier (Phase 1 fills these).
    "pc-os/lifecycle": {
      onBeforeQuit: (_h: () => void) => {},
      onPageHide: (_h: () => void) => {},
      quit: () => {},
    },
  };
}
