// A fixture app for service-bindings.test.ts: it speaks, so it needs speech.
import { say } from "../../../../../sdk/system/speech.ts";

export function create() {
  return { greet: () => say("Hello") };
}
