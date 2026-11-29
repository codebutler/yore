// docs/wren/SIGNATURES.md as a function of the registered descriptors: every
// generated module (sdk/wren/generated/). Written and checked by
// scripts/build-wren-bindings.mjs.

import { promiseFrom } from "../std/promise.ts";
import { signaturesMarkdown } from "./bindings/signatures.ts";
import { GENERATED_MODULES } from "./generated/index.ts";

export function signaturesDocument(): Promise<string> {
  return promiseFrom(() => {
    return signaturesMarkdown(GENERATED_MODULES.flatMap((m) => m.descriptors));
  });
}
