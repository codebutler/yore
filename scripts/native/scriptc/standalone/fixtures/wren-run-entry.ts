// The packaged run-time entry of a Wrench app: a made app's registry module
// over a project read from the package's resources. wren-graph.test.ts
// bundles it to prove the run path reaches no Wrench IDE code.
import { installedAppModule } from "../../../../../sdk/wren/runtime/made-app.ts";

export const module = installedAppModule("calc", "app", () =>
  Promise.reject(new Error("a fixture: nothing to load")),
);
