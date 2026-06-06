// sandbox-host — loads a windowed app into a SES Compartment and returns its
// module exports. The app's .tsx source is fetched + transpiled + evaluated by
// the shared compartment-loader with the regular app capability set
// (buildModuleMap) and the per-app /js/apps/<id>/ confinement root. Only mapped
// specifiers and the inert spec App() returns cross the membrane (gate D).
//
// HOST REALM: DOM-aware. Import only from js/system/**.

import { loadCompartmentModule } from "./compartment-loader.ts";
import { buildModuleMap } from "./module-map.ts";
import { appRoot } from "./app-registry.ts";

export type AppModule = { App: () => unknown };

// Narrows an unknown value to the AppModule.App signature so the untyped
// Record<string,unknown> exports can be returned without an unsafe cast.
function isAppFn(v: unknown): v is () => unknown {
  return typeof v === "function";
}

export async function loadApp(id: string): Promise<AppModule> {
  const appDir = `${appRoot(id)}${id}/`;
  const exports = await loadCompartmentModule({
    id,
    entryPath: `${appDir}index.tsx`,
    moduleMap: buildModuleMap(id),
    confineRoot: appDir,
    escapeMessage: (resolved) => `app "${id}" relative import escapes its directory: ${resolved}`,
  });

  const App = exports.App;
  if (!isAppFn(App)) {
    throw new Error(`app "${id}" must export a function App()`);
  }
  return { App };
}
