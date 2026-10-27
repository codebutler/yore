// Native date/time pickers can settle a chosen value before focus leaves.
// Ordinary text controls commit from shared key and focus observations.
import type { ControlState } from "./types.ts";

export function settlesNatively(inputType: ControlState["inputType"]): boolean {
  return inputType === "date" || inputType === "time";
}
