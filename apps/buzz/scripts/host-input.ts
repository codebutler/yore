// The Buzz prelude's Host.callJSON protocol. Validate at the foreign boundary;
// a Printable value is not necessarily valid chat wire text.
import { parse } from "../../../sdk/std/json.ts";
import type { JsonValue } from "../../../sdk/std/json-value.ts";

function isRecord(value: unknown): value is Record<string, JsonValue | undefined> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hostRecord(json: string): Record<string, JsonValue | undefined> {
  const value = parse(json);
  if (!isRecord(value)) throw new TypeError("Buzz host input must be a JSON object");
  return value;
}

export function hostString(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("Buzz host input must be a string");
  return value;
}

export function hostStringJson(json: string): string {
  return hostString(parse(json));
}

export function hostNumber(value: unknown): number {
  if (typeof value !== "number") throw new TypeError("Buzz host input must be a number");
  return value;
}

export function hostBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new TypeError("Buzz host input must be a boolean");
  return value;
}
