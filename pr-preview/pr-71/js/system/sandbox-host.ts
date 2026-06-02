import { Compartment, harden } from "/vendor/ses/ses.mjs";
import { buildModuleMap } from "./module-map.ts";
import { transpileToCjs } from "./transpile.ts";

export type AppModule = { App: () => unknown };

// Narrows an unknown value to the AppModule.App signature so evalModule's
// untyped Record<string,unknown> result can be returned without an unsafe cast.
function isAppFn(v: unknown): v is () => unknown {
  return typeof v === "function";
}

// Load an app into a SES Compartment and return its module exports. The app's
// .tsx source is fetched (?raw=1 → untranspiled) + transpiled to CommonJS
// host-side, then evaluated with `require` bound to (a) the pc-ui/pc-os module
// map and (b) the app's OWN relative modules (an app is multi-file: index.tsx +
// engine.ts + …). The compartment has no document/window/fetch/indexedDB
// reachable (gate D) — only mapped specifiers + the inert spec App() returns
// cross the membrane.
//
// Relative imports within an app: `require` is synchronous but fetch is not, so
// we PRE-LOAD the whole app module graph (entry + transitive `./` / `../` deps)
// up front, then a sync require resolves among the pre-loaded sources. Modules
// evaluate lazily on first require, cached by resolved path (circular-safe:
// the exports object is registered before the factory runs).
//
// This SES build ships no native ModuleSource, so we evaluate a CJS program
// (`compartment.evaluate`) rather than the ESM `compartment.import()` path.

const isRelative = (spec: string): boolean => spec.startsWith("./") || spec.startsWith("../");

// The app is served under a deploy base path that varies by host: dev "/", prod
// "/pc/", PR preview "/pc/pr-preview/pr-N/". App-source paths are LOGICAL
// "/js/apps/<id>/…" (used for confinement + module keys); the actual FETCH must
// hit the deploy base. fetch() URLs are NOT remapped by the page's import map
// (that only rewrites `import` specifiers), so resolve them here. js/system is
// the DOM-allowed realm, so reading location is permitted.
// location is a DOM-declared var (lib.dom.d.ts); this module runs in the
// browser window realm (js/system is the DOM-allowed realm per CLAUDE.md).
const DEPLOY_BASE = location.pathname.replace(/[^/]*$/, "");
// Logical "/js/apps/…" → the deploy-base URL "<base>js/apps/…".
const toFetchUrl = (logicalPath: string): string => DEPLOY_BASE + logicalPath.replace(/^\//, "");

// Resolve a relative specifier against the importing module's absolute path.
function resolveModulePath(fromPath: string, spec: string): string {
  return new URL(spec, `app:${fromPath}`).pathname;
}

// Every relative require(...) in a transpiled CJS module (so we can pre-fetch
// the dep graph). Matches require("./x") / require('../y').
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
  if (!res.ok) throw new Error(`app "${id}" module fetch failed: ${path} (${res.status})`);
  const cjs = transpileToCjs(await res.text(), path);
  sources.set(path, cjs);
  const deps = new Set<string>();
  for (const m of cjs.matchAll(RELATIVE_REQUIRE)) deps.add(confine(resolveModulePath(path, m[2])));
  for (const dep of deps) await loadSources(dep, sources, id, confine);
}

export async function loadApp(id: string): Promise<AppModule> {
  const entryPath = `/js/apps/${id}/index.tsx`;
  // CONFINEMENT: an app's relative imports may only reach its OWN directory.
  // Without this, `require("../../system/…")` would fetch + evaluate arbitrary
  // host source inside the compartment — apps must compose from their own files
  // + the module-map specifiers, nothing else (no cross-app, no system reach).
  const appDir = `/js/apps/${id}/`;
  const confine = (resolved: string): string => {
    if (!resolved.startsWith(appDir)) {
      throw new Error(`app "${id}" relative import escapes its directory: ${resolved}`);
    }
    return resolved;
  };
  const sources = new Map<string, string>();
  await loadSources(entryPath, sources, id, confine);

  const baseModuleMap = buildModuleMap(id);

  // A safe `console` for the compartment (otherwise globals are {} — gate D — so
  // app console.* would throw). Hardened FORWARDING facade (app-id prefixed); it
  // exposes no host object (takes app data, prints, returns nothing host-realm),
  // so it opens no escape.
  const appConsole = harden({
    log: (...args: unknown[]): void => console.log(`[${id}]`, ...args),
    warn: (...args: unknown[]): void => console.warn(`[${id}]`, ...args),
    error: (...args: unknown[]): void => console.error(`[${id}]`, ...args),
    info: (...args: unknown[]): void => console.info(`[${id}]`, ...args),
    debug: (...args: unknown[]): void => console.debug(`[${id}]`, ...args),
  });
  // Compartment comes from ses.mjs (allowJs, checkJs:false) → typed any; the
  // constructor accepts any argument shape without a cast.
  // Intl is endowed (a frozen, locale-only intrinsic — no host/DOM reach) so app
  // code can format dates/numbers directly; SES does not provide it by default.
  const compartment = new Compartment({ globals: { console: appConsole, Intl }, __options__: true });

  // resolvedPath → module exports (cached; circular-safe).
  const evaluated = new Map<string, Record<string, unknown>>();

  function evalModule(path: string): Record<string, unknown> {
    const cached = evaluated.get(path);
    if (cached) return cached;
    const cjs = sources.get(path);
    if (cjs == null) throw new Error(`app "${id}" module not pre-loaded: ${path}`);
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
      if (Object.prototype.hasOwnProperty.call(baseModuleMap, spec)) return baseModuleMap[spec];
      throw new Error(`app "${id}" required unmapped specifier: ${spec}`);
    });
  }

  const exports = evalModule(entryPath);
  const App = exports.App;
  if (!isAppFn(App)) {
    throw new Error(`app "${id}" must export a function App()`);
  }
  return { App };
}
