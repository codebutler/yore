/**
 * A tagged service module for the generator PoC (scripts/poc/wren-gen.poc.ts):
 * proves the `@wren-*` tag reader against real JSDoc on real declarations.
 * Outside every tsconfig; imported only by the PoC.
 *
 * @wren-service Fixture
 */

/** Adds two numbers. */
export function add(a: number, b: number): number {
  return a + b;
}

/** The n-th item of a list, counting from 0.
 *  @wren-name at
 *  @wren-int index */
export function itemAt(items: readonly string[], index: number): string | null {
  return items[index] ?? null;
}

/** Waits, then answers. A Promise return parks the calling fiber. */
export async function later(ms: number): Promise<string> {
  await new Promise((r) => setTimeout(r, ms));
  return `waited ${String(ms)}`;
}

/** Internal plumbing scripts never need.
 *  @wren-hidden */
export function internalReset(): void {}

/** A mood. */
export function mood(kind: "happy" | "sad" | "flat"): string {
  return kind.toUpperCase();
}
