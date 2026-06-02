// load-chrome — host-realm loader for privileged system-chrome units.
//
// Twin of launch-visual.ts's `loadAppWithExtras` — loads a chrome unit's
// source into a SES Compartment with the ELEVATED capability set
// (buildChromeModuleMap) rather than the regular app map (buildModuleMap).
// The elevated set adds pc-os/apps + pc-os/session (and future renderer,
// float-controller, window-controller caps as the blueprint §2 build order
// progresses). Regular apps NEVER get these.
//
// A chrome unit is a .tsx file under js/system/** that exports a function
// Chrome() → unknown (the inert ElementSpec tree the host renderer realizes).
// loadChrome() fetches the source, transpiles, evaluates, calls Chrome(), and
// returns the inert spec. All DOM work — realize, mountRoot, float management —
// stays host-realm after this call returns.
//
// CONFINEMENT: the chrome unit may import its own relative deps (within the
// same js/system/taskbar/ or js/system/ subtree), but the confine() guard
// enforces that relative paths cannot escape the containing system subtree
// (mirroring the per-app /js/apps/<id>/ confinement in sandbox-host.ts).
// A chrome unit cannot escape further than js/system/** — the renderer host
// ops and VFS backends are genuinely absent in the compartment; the only
// host-reach is through the module-map's inert capability calls.
//
// HOST REALM: DOM-aware (location, fetch). Import only from js/system/**.

import { buildChromeModuleMap } from "./module-map.ts";
import { Compartment, harden } from "/vendor/ses/ses.mjs";
import { transpileToCjs } from "./transpile.ts";

const isRelative = (spec: string): boolean => spec.startsWith("./") || spec.startsWith("../");

// Deploy-base detection mirrors sandbox-host.ts — the same deploy-path concern
// applies to chrome source fetches (dev "/", prod "/pc/", PR preview path).
const DEPLOY_BASE = location.pathname.replace(/[^/]*$/, "");
const toFetchUrl = (logicalPath: string): string => DEPLOY_BASE + logicalPath.replace(/^\//, "");

function resolveModulePath(fromPath: string, spec: string): string {
  // `app:` (a non-special scheme) so URL resolution keeps the full pathname —
  // Chromium mangles the special `chrome:` scheme (drops the leading /js segment).
  return new URL(spec, `app:${fromPath}`).pathname;
}

const RELATIVE_REQUIRE = /require\(\s*(['"])(\.\.?\/[^'"]+)\1\s*\)/g;

// Pre-load the chrome unit's source + all transitive relative deps (same
// pattern as sandbox-host.ts and launch-visual.ts). Recursive; async up-front
// so evalModule is synchronous and circular-safe.
async function loadSources(
  path: string,
  sources: Map<string, string>,
  chromeId: string,
  confine: (resolved: string) => string,
): Promise<void> {
  if (sources.has(path)) return;
  const res = await fetch(`${toFetchUrl(path)}?raw=1`, { cache: "no-cache" });
  if (!res.ok)
    throw new Error(`chrome unit "${chromeId}" module fetch failed: ${path} (${res.status})`);
  const cjs = transpileToCjs(await res.text(), path);
  sources.set(path, cjs);
  const deps = new Set<string>();
  for (const m of cjs.matchAll(RELATIVE_REQUIRE))
    deps.add(confine(resolveModulePath(path, m[2])));
  for (const dep of deps) await loadSources(dep, sources, chromeId, confine);
}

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
 * "/js/system/taskbar/clock.tsx"). The unit may use relative imports within
 * the same system subtree; the confine guard prevents escaping it.
 *
 * @param chromeId    Stable id for this chrome unit (e.g. "chrome/clock").
 *                    Used to namespace pc-os/storage and for log prefixes.
 * @param entryPath   Logical absolute path to the chrome unit's entry module.
 * @param systemRoot  Logical prefix the confine guard enforces (defaults to
 *                    "/js/system/"). Relative imports may not escape this dir.
 * @returns           The Chrome() export factory from the loaded module.
 */
export async function loadChrome(
  chromeId: string,
  entryPath: string,
  systemRoot = "/js/system/",
): Promise<LoadedChrome> {
  const confine = (resolved: string): string => {
    if (!resolved.startsWith(systemRoot))
      throw new Error(
        `chrome unit "${chromeId}" relative import escapes its system subtree: ${resolved}`,
      );
    return resolved;
  };

  const sources = new Map<string, string>();
  await loadSources(entryPath, sources, chromeId, confine);

  const moduleMap: Record<string, object> = buildChromeModuleMap(chromeId);

  const chromeConsole = harden({
    log: (...args: unknown[]): void => console.log(`[${chromeId}]`, ...args),
    warn: (...args: unknown[]): void => console.warn(`[${chromeId}]`, ...args),
    error: (...args: unknown[]): void => console.error(`[${chromeId}]`, ...args),
    info: (...args: unknown[]): void => console.info(`[${chromeId}]`, ...args),
    debug: (...args: unknown[]): void => console.debug(`[${chromeId}]`, ...args),
  });

  const compartment = new Compartment({
    // Intl endowed (frozen, locale-only intrinsic; SES omits it by default) so
    // chrome units can format dates/numbers directly.
    globals: { console: chromeConsole, Intl },
    __options__: true,
  });

  const evaluated = new Map<string, Record<string, unknown>>();

  function evalModule(path: string): Record<string, unknown> {
    const cached = evaluated.get(path);
    if (cached) return cached;
    const cjs = sources.get(path);
    if (cjs == null)
      throw new Error(`chrome unit "${chromeId}" module not pre-loaded: ${path}`);
    const moduleObj: { exports: Record<string, unknown> } = { exports: {} };
    evaluated.set(path, moduleObj.exports);
    const factory: (
      m: { exports: Record<string, unknown> },
      e: Record<string, unknown>,
      r: (s: string) => object,
    ) => void = compartment.evaluate(
      `(function (module, exports, require) {\n${cjs}\n})`,
    );
    factory(moduleObj, moduleObj.exports, makeRequire(path));
    evaluated.set(path, moduleObj.exports);
    return moduleObj.exports;
  }

  function makeRequire(fromPath: string): (spec: string) => object {
    return harden((spec: string): object => {
      if (isRelative(spec))
        return evalModule(confine(resolveModulePath(fromPath, spec)));
      if (Object.prototype.hasOwnProperty.call(moduleMap, spec))
        return moduleMap[spec];
      throw new Error(`chrome unit "${chromeId}" required unmapped specifier: ${spec}`);
    });
  }

  const exports = evalModule(entryPath);
  const Chrome = exports.Chrome;
  if (!isChromeFn(Chrome))
    throw new Error(
      `chrome unit "${chromeId}" must export a function Chrome() — got ${typeof Chrome}`,
    );
  return { Chrome };
}
