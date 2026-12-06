// Mac OS X 10.6.7 for the Champagne app: where the system image of the
// champagne-root package lives, and the record that a launch used it. The
// image is read in place from its host, piece by piece, by the vendored
// launcher (vendor/champagne); see sdk/system/packages/internal/champagne-root.ts
// for the channel and the cache, and the fork's docs/browser-display.md for
// the launcher. Not a Wren service: a program runs Snow Leopard programs
// through the Champagne app, not through this module.

export {
  resolveChampagneRoot,
  markChampagneRootLaunched,
  pruneChampagneRootCaches,
  ChampagneRootUnavailableError,
  type ChampagneRoot,
} from "../system/packages/internal/champagne-root.ts";
