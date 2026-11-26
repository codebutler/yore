// A fixture app for service-bindings.test.ts: it names a speech type and
// never speaks, so it needs no speech binding.
import type { Voice } from "../../../../../sdk/system/speech.ts";

export function create(voice: Voice | null) {
  return { voice };
}
