// Stored desktop positions may include keys written by older shell versions.
// Keep those values intact when updating one icon, and admit coordinates only
// when the layout actually reads them.
function isPositionDictionary(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseBuiltinPositions(json: string): Record<string, unknown> {
  const value: unknown = JSON.parse(json);
  return isPositionDictionary(value) ? value : {};
}

export function builtinPosition(value: unknown): { x: number; y: number } | null {
  if (
    value !== null &&
    typeof value === "object" &&
    "x" in value &&
    "y" in value &&
    typeof value.x === "number" &&
    typeof value.y === "number"
  ) {
    return { x: value.x, y: value.y };
  }
  return null;
}
