// Awareness is peer-provided JSON. Only complete cursor values can become
// VectorCanvas geometry; strings are kept exactly as received.
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
export function brushCursorState(
  value: unknown,
  clientId: number,
): {
  x: number;
  y: number;
  pubkey: string;
  name: string;
} | null {
  if (!record(value)) return null;
  const cursor = value.cursor;
  const user = value.user;
  if (!record(cursor) || !record(user)) return null;
  const { x, y } = cursor;
  if (typeof x !== "number" || typeof y !== "number") return null;
  const pubkey = user.pubkey || String(clientId);
  const name = user.name || "";
  if (typeof pubkey !== "string" || typeof name !== "string") return null;
  return { x, y, pubkey, name };
}
