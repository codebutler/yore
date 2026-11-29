import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

export type ScenarioStep =
  | { readonly type: "input"; readonly values: readonly number[]; readonly text: string }
  | { readonly type: "wait"; readonly frames: number }
  | { readonly type: "wait-for-text"; readonly text: string; readonly maxFrames: number }
  | { readonly type: "wait-for-assets"; readonly maxFrames: number }
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  | { readonly type: "hide" | "show" | "dispose" }
  | { readonly type: "checkpoint"; readonly image: string; readonly snapshot: string };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function integer(value: unknown, minimum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum)
    throw new TypeError("Invalid scenario integer");
  return value;
}
function path(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value))
    throw new TypeError("Scenario paths must be absolute");
  return value;
}
function step(value: unknown): ScenarioStep {
  if (!record(value)) throw new TypeError("Invalid scenario step");
  switch (value.type) {
    case "input": {
      if (
        !Array.isArray(value.values) ||
        value.values.length !== 16 ||
        typeof value.text !== "string"
      )
        throw new TypeError("Input requires sixteen SDL values and text");
      const values = value.values.map((item: unknown) => {
        if (typeof item !== "number" || !Number.isFinite(item))
          throw new TypeError("Invalid SDL value");
        return item;
      });
      return { type: "input", values, text: value.text };
    }
    case "wait":
      return { type: "wait", frames: integer(value.frames, 0) };
    case "wait-for-text":
      if (typeof value.text !== "string" || !value.text.length)
        throw new TypeError("Expected nonempty checkpoint text");
      return { type: "wait-for-text", text: value.text, maxFrames: integer(value.maxFrames, 1) };
    case "wait-for-assets":
      return { type: "wait-for-assets", maxFrames: integer(value.maxFrames, 1) };
    case "resize":
      return { type: "resize", width: integer(value.width, 1), height: integer(value.height, 1) };
    case "hide":
      return { type: "hide" };
    case "show":
      return { type: "show" };
    case "dispose":
      return { type: "dispose" };
    case "checkpoint":
      return { type: "checkpoint", image: path(value.image), snapshot: path(value.snapshot) };
    default:
      throw new TypeError(`Unsupported scenario operation: ${String(value.type)}`);
  }
}

/** Scenario data never supplies app callbacks or bypasses the native input decoder. */
export function readScenario(file: string): ScenarioStep[] {
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!record(value) || !Array.isArray(value.steps)) throw new TypeError("Scenario requires steps");
  return value.steps.map(step);
}
