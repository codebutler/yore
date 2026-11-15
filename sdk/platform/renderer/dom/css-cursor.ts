import type { PaintState } from "../types.ts";

function namedCursor(value: string): string {
  return `var(--cursor-${value}, ${value})`;
}

function cssString(value: string): string {
  let serialized = '"';
  for (const character of value) {
    const point = character.codePointAt(0);
    if (point === undefined) throw new Error("CSS cursor character has no code point");
    serialized +=
      character === "\\"
        ? "\\\\"
        : character === '"'
          ? '\\"'
          : point <= 0x1f || point === 0x7f
            ? `\\${point.toString(16)} `
            : character;
  }
  return `${serialized}"`;
}

/** Serialize the closed neutral cursor value for a browser-owned CSS surface. */
export function cssCursor(value: PaintState["cursor"]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return namedCursor(value);
  if (!Number.isFinite(value.hotspot[0]) || !Number.isFinite(value.hotspot[1]))
    return value.fallback;
  return `url(${cssString(value.image)}) ${String(value.hotspot[0])} ${String(value.hotspot[1])}, ${value.fallback}`;
}
