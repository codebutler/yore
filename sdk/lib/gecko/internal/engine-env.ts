/** Apply diagnostic env overrides without changing the JIT's sole switch. */
export function applyGeckoEngineEnvOverrides(
  env: Record<string, string>,
  raw: string | null,
): boolean {
  if (!raw) return true;
  let values: unknown;
  try {
    values = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!values || typeof values !== "object" || Array.isArray(values)) return false;
  for (const [key, value] of Object.entries(values))
    if (/^[A-Z][A-Z0-9_]*$/.test(key) && key !== "GECKO_NOWASMJIT" && typeof value === "string")
      env[key] = value;
  return true;
}
