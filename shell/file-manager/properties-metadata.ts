// Metadata stays opaque: callers may attach arbitrary own xattrs. Only the
// fields consumed as File rows need admission when a follow notification arrives.
export interface PropertiesEntry {
  id?: string;
  type?: string;
  path?: string | null;
  label?: string;
  name?: string;
  size?: number;
  body?: unknown;
  _resolvedSize?: number;
  target?: string;
  appId?: string;
  year?: string | number;
  modifiedAt?: number;
  originalPath?: string | null;
  [key: string]: unknown;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPropertiesEntry(value: unknown): value is PropertiesEntry {
  if (!record(value)) return false;
  for (const key of ["id", "type", "label", "name", "target", "appId"]) {
    if (value[key] !== undefined && typeof value[key] !== "string") return false;
  }
  for (const key of ["size", "_resolvedSize", "modifiedAt"]) {
    if (value[key] !== undefined && typeof value[key] !== "number") return false;
  }
  for (const key of ["path", "originalPath"]) {
    if (value[key] != null && typeof value[key] !== "string") return false;
  }
  return (
    value.year === undefined || typeof value.year === "string" || typeof value.year === "number"
  );
}

export function titleCase(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
  return spaced.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatPropertyValue(value: unknown): string | undefined {
  if (value == null) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    // Legacy xattr fallback deliberately invokes native String coercion on
    // non-JSON values, including its receiver, hint and possible thrown identity.
    // oxlint-disable-next-line typescript/no-base-to-string
    return String(value);
  }
}
