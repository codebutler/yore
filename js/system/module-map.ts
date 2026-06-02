import * as pcui from "/js/lib/pc-ui/index.ts";
import * as jsxRuntime from "/js/lib/pc-ui/jsx-runtime.ts";
import * as pcosMenu from "/js/lib/pc-os/menu.ts";
import * as pcosVfs from "/js/lib/pc-os/vfs.ts";
import * as pcosDialog from "/js/lib/pc-os/dialog.ts";
import * as pcosTime from "/js/lib/pc-os/time.ts";
import * as pcosTheme from "/js/lib/pc-os/theme.ts";
import * as pcosFiles from "/js/lib/pc-os/files.ts";
import * as pcosDocuments from "/js/lib/pc-os/documents.ts";
import { createStorage } from "/js/lib/pc-os/storage.ts";
import * as pcosKeyboard from "/js/lib/pc-os/keyboard.ts";

// The require-resolution map the app Compartment sees. Specifier → a host
// module namespace. Host-instantiated: the compartment shares the host's ONE
// pc-ui (and jsx-runtime) instance, so Solid + emotion stay host-realm and all
// reactivity is created host-side (Phase 0 spike gate B). The compartment's
// CJS code calls `require(spec)` (supplied by sandbox-host) which reads this.
//
// The jsx-runtime entry is needed because sucrase's automatic JSX runtime
// rewrites `<Box/>` to `require("/js/lib/pc-ui/jsx-runtime").jsx(...)`.
//
// pc-os/* are imperative service facades (NOT widgets) — thin curated wrappers
// over host-side engines (menu-host, window-manager, …) + carried v1 services
// (vfs). Added as built. NOTE: some facades (pc-os/vfs) wrap browser-only v1
// code (window/IDB at load), so this module — and anything importing it — is
// NOT headless-importable; the map's correctness is verified in the browser
// (the per-app e2es), and headless tests import individual headless-safe facades
// directly (see js/lib/pc-os/menu.test.ts / storage.test.ts).
//
// Takes the calling app's id so per-app NAMESPACED facades (pc-os/storage) bind
// the namespace at load — not forgeable by app code.
export function buildModuleMap(appId: string): Record<string, object> {
  return {
    "pc-ui": pcui,
    "/js/lib/pc-ui/jsx-runtime": jsxRuntime,
    "pc-os/menu": pcosMenu,
    "pc-os/vfs": pcosVfs,
    "pc-os/dialog": pcosDialog,
    "pc-os/time": pcosTime,
    "pc-os/theme": pcosTheme,
    "pc-os/files": pcosFiles,
    "pc-os/documents": pcosDocuments,
    "pc-os/keyboard": pcosKeyboard,
    "pc-os/storage": createStorage(appId),
    // No-op pc-os/lifecycle entry (full module is a later phase).
    "pc-os/lifecycle": {
      onBeforeQuit: (_h: () => void) => {},
      onPageHide: (_h: () => void) => {},
      quit: () => {},
    },
  };
}
