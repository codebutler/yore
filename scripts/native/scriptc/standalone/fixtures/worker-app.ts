// A fixture app for app-worker-entries.test.ts: its program runs in an app
// worker whose bundle carries it, and says which app it was made for.
import type { AppFactoryContext } from "../../../../../sdk/system/apps/internal/app-registry-types.ts";

export function create(context: AppFactoryContext) {
  return { greet: () => `hello from ${context.appId}` };
}
