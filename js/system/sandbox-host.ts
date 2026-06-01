import { Compartment, harden } from "/vendor/ses/ses.mjs";
import { buildModuleMap } from "./module-map.ts";
import { transpileToCjs } from "./transpile.ts";

export type AppModule = { App: () => unknown };

// Fetch the app's raw .tsx source, transpile it to CommonJS host-side, and
// evaluate it inside a SES Compartment with endowments:{} and a `require`
// bound to the pc-ui/pc-os module map. The compartment has no document/window/
// fetch/indexedDB reachable (gate D) — only the mapped specifiers + the inert
// widget spec its App() returns cross the membrane.
//
// NOTE on the API shape: this SES build ships no native ModuleSource, so the
// documented `compartment.import()` ESM path is unavailable. We evaluate a CJS
// program (`compartment.evaluate`) instead — the spike-pinned contract (sealed
// DOM, host-realm reactivity, inert specs) holds regardless of which API does
// the evaluation.
export async function loadApp(id: string): Promise<AppModule> {
  const path = `/js/apps/${id}/index.tsx`;
  // `?raw` makes the SW serve the source untranspiled so we transpile to CJS.
  const src = await (await fetch(`${path}?raw=1`, { cache: "no-cache" })).text();
  const cjs = transpileToCjs(src, path);

  const moduleMap = buildModuleMap(id);
  const require = harden((spec: string): object => {
    if (Object.prototype.hasOwnProperty.call(moduleMap, spec)) return moduleMap[spec];
    throw new Error(`app "${id}" required unmapped specifier: ${spec}`);
  });

  // A safe `console` for the compartment. The compartment otherwise has NO
  // globals (no document/window/fetch — gate D), but app code legitimately logs
  // (debugging; many carried v1 apps call console.*), and without this those
  // calls throw "Cannot read properties of undefined". This is a hardened
  // FORWARDING facade (app-id prefixed) — it exposes no host object to the app
  // (the methods take app data and print it; nothing host-realm is returned), so
  // it opens no escape. Only the common methods; anything else is undefined.
  const appConsole = harden({
    log: (...args: unknown[]): void => console.log(`[${id}]`, ...args),
    warn: (...args: unknown[]): void => console.warn(`[${id}]`, ...args),
    error: (...args: unknown[]): void => console.error(`[${id}]`, ...args),
    info: (...args: unknown[]): void => console.info(`[${id}]`, ...args),
    debug: (...args: unknown[]): void => console.debug(`[${id}]`, ...args),
  });
  const compartment = new Compartment({ globals: { console: appConsole }, __options__: true } as never);
  // Wrap the CJS program in a factory so module/exports/require are scoped
  // locals, not compartment globals (keeps the global namespace clean).
  const factory = (compartment as { evaluate: (s: string) => unknown }).evaluate(
    `(function (module, exports, require) {\n${cjs}\n})`,
  ) as (
    m: { exports: Record<string, unknown> },
    e: Record<string, unknown>,
    r: typeof require,
  ) => void;

  const moduleObj = { exports: {} as Record<string, unknown> };
  factory(moduleObj, moduleObj.exports, require);

  const App = moduleObj.exports.App;
  if (typeof App !== "function") {
    throw new Error(`app "${id}" must export a function App()`);
  }
  return { App: App as () => unknown };
}
