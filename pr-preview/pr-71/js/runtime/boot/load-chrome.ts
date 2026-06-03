// load-chrome — host-realm loader for privileged system-chrome units.
//
// Loads a chrome unit's source into a SES Compartment via the shared
// compartment-loader with the ELEVATED capability set (buildChromeModuleMap)
// rather than the regular app map (buildModuleMap). The elevated set adds
// pc-os/apps + pc-os/session (and future renderer, float-controller,
// window-controller caps as the blueprint §2 build order progresses). Regular
// apps NEVER get these.
//
// A chrome unit is a .tsx file under js/chrome/** that exports a function
// Chrome() → unknown (the inert ElementSpec tree the host renderer realizes).
// loadChrome() loads + evaluates the unit and returns its Chrome() export. All
// DOM work — realize, mountRoot, float management — stays host-realm after this
// call returns.
//
// CONFINEMENT: the chrome unit may import its own relative deps within its
// system subtree, but cannot escape `systemRoot` (defaults to /js/chrome/).
// The renderer host ops and VFS backends are genuinely absent in the
// compartment; the only host-reach is through the module-map's inert capability
// calls.
//
// HOST REALM: DOM-aware (location, fetch). Import only from js/chrome/**.

import { loadCompartmentModule } from "./compartment-loader.ts";
import { buildChromeModuleMap } from "./module-map.ts";

/** The surface a chrome unit's Chrome() factory returns (inert spec). */
type ChromeFn = () => unknown;

interface LoadedChrome {
  Chrome: ChromeFn;
}

function isChromeFn(v: unknown): v is ChromeFn {
  return typeof v === "function";
}

/**
 * Load a system-chrome unit into a privileged SES Compartment.
 *
 * The entry path must be a logical absolute path (e.g.
 * "/js/chrome/taskbar/clock.tsx"). The unit may use relative imports within
 * the same system subtree; the confine guard prevents escaping it.
 *
 * @param chromeId    Stable id for this chrome unit (e.g. "chrome/clock").
 *                    Used to namespace pc-os/storage and for log prefixes.
 * @param entryPath   Logical absolute path to the chrome unit's entry module.
 * @param systemRoot  Logical prefix the confine guard enforces (defaults to
 *                    "/js/chrome/"). Relative imports may not escape this dir.
 * @returns           The Chrome() export factory from the loaded module.
 */
export async function loadChrome(
  chromeId: string,
  entryPath: string,
  systemRoot = "/js/chrome/",
): Promise<LoadedChrome> {
  const exports = await loadCompartmentModule({
    id: chromeId,
    entryPath,
    moduleMap: buildChromeModuleMap(chromeId),
    confineRoot: systemRoot,
    escapeMessage: (resolved) =>
      `chrome unit "${chromeId}" relative import escapes its system subtree: ${resolved}`,
  });

  const Chrome = exports.Chrome;
  if (!isChromeFn(Chrome))
    throw new Error(
      `chrome unit "${chromeId}" must export a function Chrome() — got ${typeof Chrome}`,
    );
  return { Chrome };
}
