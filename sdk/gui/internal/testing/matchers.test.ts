/** Bun asymmetric matchers are opaque expected values. Keep their upstream
 * any return from leaking into typed fixture records without changing oracles. */
import { expect } from "bun:test";
export function objectContaining(value: object): unknown {
  return expect.objectContaining(value);
}
export function arrayContaining(values: unknown[]): unknown {
  return expect.arrayContaining(values);
}
