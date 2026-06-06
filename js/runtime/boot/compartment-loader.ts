// compartment-loader — the shared SES compartment module loader behind every
// privileged unit launcher (apps via sandbox-host, system chrome via
// load-chrome, visual-kind apps via launch-visual).
//
// A unit's .tsx/.ts source is fetched (?raw=1 → untranspiled) and transpiled to
// CommonJS host-side, then evaluated inside a SES Compartment whose only
// reachable capabilities are (a) a per-id forwarding `console`, (b) the
// locale-only `Intl` intrinsic, (c) the frozen 2003-pinned `Temporal` (its `Now`
// reflects the pinned instant), (d) any `extraGlobals` the caller endows, and
// (e) the supplied module map. The compartment has no document/window/fetch/
// indexedDB (gate D) — only mapped specifiers and the unit's OWN relative
// modules (a unit is multi-file: index.tsx + engine.ts + …) cross the membrane.
//
// Relative imports: `require` is synchronous but fetch is not, so the whole unit
// module graph (entry + transitive `./` / `../` deps) is PRE-LOADED up front,
// then a sync require resolves among the pre-loaded sources. Modules evaluate
// lazily on first require, cached by resolved path (circular-safe: the exports
// object is registered before the factory runs).
//
// CONFINEMENT: a relative import may only resolve within `confineRoot` (e.g.
// /js/apps/<id>/ for an app, /js/chrome/ for a chrome unit). Without this,
// `require("../../system/…")` would fetch + evaluate arbitrary host source
// inside the compartment.
//
// This SES build ships no native ModuleSource, so a CJS program is evaluated
// (`compartment.evaluate`) rather than the ESM `compartment.import()` path.
//
// HOST REALM: DOM-aware (reads location for the deploy base, calls fetch).
// Import only from js/system/**.

import { Compartment, harden } from "/vendor/ses/ses.mjs";
import { transpileToCjs } from "./transpile.ts";
import { Temporal } from "./tamed-temporal.ts";

const isRelative = (spec: string): boolean => spec.startsWith("./") || spec.startsWith("../");

// The unit is served under a deploy base path that varies by host: dev "/", prod
// "/pc/", PR preview "/pc/pr-preview/pr-N/". Source paths are LOGICAL
// "/js/…" (used for confinement + module keys); the actual FETCH must hit the
// deploy base. fetch() URLs are NOT remapped by the page's import map (that only
// rewrites `import` specifiers), so resolve them here. js/system is the
// DOM-allowed realm, so reading location is permitted.
const DEPLOY_BASE = location.pathname.replace(/[^/]*$/, "");
// Logical "/js/…" → the deploy-base URL "<base>js/…".
const toFetchUrl = (logicalPath: string): string => DEPLOY_BASE + logicalPath.replace(/^\//, "");

// Resolve a relative specifier against the importing module's absolute path.
// `app:` (a non-special scheme) keeps the full pathname — Chromium mangles the
// special `chrome:` scheme (drops the leading /js segment).
function resolveModulePath(fromPath: string, spec: string): string {
  return new URL(spec, `app:${fromPath}`).pathname;
}

// Every relative require(...) in a transpiled CJS module (so the dep graph can
// be pre-fetched). Matches require("./x") / require('../y').
const RELATIVE_REQUIRE = /require\(\s*(['"])(\.\.?\/[^'"]+)\1\s*\)/g;

// Recursively fetch + transpile the entry and all its transitive relative deps
// into `sources` (resolvedPath → CJS). Async; runs before any evaluation.
async function loadSources(
  path: string,
  sources: Map<string, string>,
  id: string,
  confine: (resolved: string) => string,
): Promise<void> {
  if (sources.has(path)) return;
  const res = await fetch(`${toFetchUrl(path)}?raw=1`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`unit "${id}" module fetch failed: ${path} (${res.status})`);
  const cjs = transpileToCjs(await res.text(), path);
  sources.set(path, cjs);
  const deps = new Set<string>();
  for (const m of cjs.matchAll(RELATIVE_REQUIRE)) deps.add(confine(resolveModulePath(path, m[2])));
  for (const dep of deps) await loadSources(dep, sources, id, confine);
}

/** A hardened, app-id-prefixed forwarding console (the only logging seam the
 * compartment gets — it exposes no host object: takes data, prints, returns
 * nothing host-realm). */
function makeConsole(id: string): object {
  return harden({
    log: (...args: unknown[]): void => console.log(`[${id}]`, ...args),
    warn: (...args: unknown[]): void => console.warn(`[${id}]`, ...args),
    error: (...args: unknown[]): void => console.error(`[${id}]`, ...args),
    info: (...args: unknown[]): void => console.info(`[${id}]`, ...args),
    debug: (...args: unknown[]): void => console.debug(`[${id}]`, ...args),
  });
}

/** Everything a unit launcher supplies that genuinely differs between apps,
 * chrome units, and visual-kind apps. */
export interface CompartmentLoadOptions {
  /** Stable id for the unit — namespaces pc-os/storage and prefixes logs. */
  id: string;
  /** Logical absolute path to the unit's entry module (e.g.
   * "/js/apps/<id>/index.tsx" or "/js/chrome/taskbar/clock.tsx"). */
  entryPath: string;
  /** Specifier → host-instantiated module the unit may `require`. */
  moduleMap: Record<string, object>;
  /** Logical prefix relative imports may not escape (e.g. "/js/apps/<id>/" or
   * "/js/chrome/"). */
  confineRoot: string;
  /** Builds the "import escapes its confinement root" error message. */
  escapeMessage?: (resolved: string) => string;
  /** Extra globals endowed beyond the standard set (`console`/`Intl`/`Temporal`/`TextEncoder`/`TextDecoder`). */
  extraGlobals?: Record<string, unknown>;
}

/**
 * Load a unit's module graph into a SES Compartment and return the entry
 * module's exports. The caller validates + extracts its own expected export
 * (App / Chrome / …) from the returned record.
 *
 * Intl is endowed for ALL units (a frozen, locale-only intrinsic — no host/DOM
 * reach — that SES omits by default) so unit code can format dates/numbers
 * directly. Temporal is likewise endowed: the frozen vendored polyfill with a
 * 2003-pinned `Now` (see tamed-temporal.ts), so Temporal.Now.plainDateISO() et
 * al. read the pinned instant rather than the real clock. TextEncoder/TextDecoder
 * round out the safe-intrinsic set (string ↔ UTF-8 bytes — no host reach; the
 * Function-constructor escape through them is dead post-lockdown) so unit code
 * can encode for crypto / hashing (pc-os/identity sign-verify) without a cap.
 */
export async function loadCompartmentModule(
  opts: CompartmentLoadOptions,
): Promise<Record<string, unknown>> {
  const { id, entryPath, moduleMap, confineRoot, extraGlobals } = opts;
  const escapeMessage =
    opts.escapeMessage ??
    ((resolved: string): string =>
      `unit "${id}" relative import escapes its confinement root: ${resolved}`);

  const confine = (resolved: string): string => {
    if (!resolved.startsWith(confineRoot)) throw new Error(escapeMessage(resolved));
    return resolved;
  };

  const sources = new Map<string, string>();
  await loadSources(entryPath, sources, id, confine);

  // Compartment comes from ses.mjs (allowJs, checkJs:false) → typed any; the
  // constructor accepts any argument shape without a cast.
  const compartment = new Compartment({
    globals: { console: makeConsole(id), Intl, Temporal, TextEncoder, TextDecoder, ...extraGlobals },
    __options__: true,
  });

  // resolvedPath → module exports (cached; circular-safe).
  const evaluated = new Map<string, Record<string, unknown>>();

  function evalModule(path: string): Record<string, unknown> {
    const cached = evaluated.get(path);
    if (cached) return cached;
    const cjs = sources.get(path);
    if (cjs == null) throw new Error(`unit "${id}" module not pre-loaded: ${path}`);
    const moduleObj: { exports: Record<string, unknown> } = { exports: {} };
    // Register BEFORE running the factory so a circular require returns the
    // (partial) exports rather than re-evaluating.
    evaluated.set(path, moduleObj.exports);
    // Wrap as a factory so module/exports/require are scoped locals.
    // compartment is any-typed (ses.mjs, checkJs:false); evaluate() returns any.
    // The variable annotation fixes the type without a cast expression.
    const factory: (
      m: { exports: Record<string, unknown> },
      e: Record<string, unknown>,
      r: (s: string) => object,
    ) => void = compartment.evaluate(`(function (module, exports, require) {\n${cjs}\n})`);
    factory(moduleObj, moduleObj.exports, makeRequire(path));
    // A module may reassign module.exports wholesale.
    evaluated.set(path, moduleObj.exports);
    return moduleObj.exports;
  }

  function makeRequire(fromPath: string): (spec: string) => object {
    return harden((spec: string): object => {
      if (isRelative(spec)) return evalModule(confine(resolveModulePath(fromPath, spec)));
      if (Object.prototype.hasOwnProperty.call(moduleMap, spec)) return moduleMap[spec];
      throw new Error(`unit "${id}" required unmapped specifier: ${spec}`);
    });
  }

  return evalModule(entryPath);
}
