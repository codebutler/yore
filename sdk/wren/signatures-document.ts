// docs/wren/SIGNATURES.md as a function of the registered descriptors: every
// generated module (js/wren/generated/) and the descriptor sets not generated
// yet (Wrench's object model, until G1). Written and checked by
// scripts/build-wren-bindings.mjs.

import { signaturesMarkdown } from "./bindings/signatures.ts";
import { GENERATED_MODULES } from "./generated/index.ts";
import { WRENCH_DESCRIPTORS } from "../wrench-runtime/model/index.ts";

export async function signaturesDocument(): Promise<string> {
  return signaturesMarkdown([
    ...GENERATED_MODULES.flatMap((m) => m.descriptors),
    ...WRENCH_DESCRIPTORS,
  ]);
}
