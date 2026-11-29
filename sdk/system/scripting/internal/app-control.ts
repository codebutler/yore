// The "Allow scripts to control <App>?" gate, one per caller: Apps' Standard
// Suite and verbs (sdk/system/scripting/apps.ts) and every app's generated
// Wren service (app-service.ts) ask through the same one, so a caller's
// "Once" answer covers both for as long as the caller runs. A caller with no
// signal (a TypeScript program) shares one.

import { createScriptPermissionGate } from "./permissions.ts";

export type AppControlGate = ReturnType<typeof createScriptPermissionGate>;

const gates = new WeakMap<AbortSignal, AppControlGate>();
const anyCaller = new AbortController().signal;

/** The app-control permission gate of the caller whose lifetime is `signal`. */
export function appControlGate(signal: AbortSignal | undefined): AppControlGate {
  const key = signal ?? anyCaller;
  let gate = gates.get(key);
  if (!gate) {
    gate = createScriptPermissionGate();
    gates.set(key, gate);
  }
  return gate;
}
