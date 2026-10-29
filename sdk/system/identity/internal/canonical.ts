/**
 * Signed JSON must include every nested field. An array replacer is an allow-list
 * at every depth: JSON.stringify({body:{text:"hi"}}, ["body"]) yields
 * {"body":{}}. Sort object keys recursively instead, retaining JSON's scalar
 * spelling and omitted undefined object properties. Values JSON would lose are
 * rejected so signer and verifier cannot disagree about their meaning.
 */
export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue | undefined };

export class CanonicalJsonError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(`${message} at ${path}`);
    this.name = "CanonicalJsonError";
  }
}

const keyPath = (path: string, key: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;

/** Deterministic JSON text with recursive UTF-16 key ordering. */
export function canonicalJson(value: CanonicalValue): string {
  const stack = new Set<object>();
  function encode(item: unknown, path: string, depth: number): string {
    if (depth > 32) throw new CanonicalJsonError("Maximum depth exceeded", path);
    if (item === null) return "null";
    if (typeof item === "string" || typeof item === "boolean") return JSON.stringify(item);
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new CanonicalJsonError("Non-finite number", path);
      return JSON.stringify(item);
    }
    if (typeof item !== "object") throw new CanonicalJsonError("Non-JSON value", path);
    if (stack.has(item)) throw new CanonicalJsonError("Cycle", path);
    const array = Array.isArray(item);
    if (
      !array &&
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== null
    )
      throw new CanonicalJsonError("Non-plain object", path);
    stack.add(item);
    try {
      if (
        Object.getOwnPropertySymbols(item).some((key) =>
          Object.prototype.propertyIsEnumerable.call(item, key),
        )
      )
        throw new CanonicalJsonError("Symbol key", path);
      if (array) {
        for (const key of Object.keys(item)) {
          if (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)
            throw new CanonicalJsonError("Non-index array property", keyPath(path, key));
        }
        const parts: string[] = [];
        for (let i = 0; i < item.length; i++) {
          if (!Object.prototype.hasOwnProperty.call(item, i))
            throw new CanonicalJsonError("Sparse array", `${path}[${i}]`);
          parts.push(encode(item[i], `${path}[${i}]`, depth + 1));
        }
        return `[${parts.join(",")}]`;
      }
      const parts: string[] = [];
      for (const key of Object.keys(item).sort()) {
        const child = (item as Record<string, unknown>)[key];
        if (child === undefined) continue;
        parts.push(`${JSON.stringify(key)}:${encode(child, keyPath(path, key), depth + 1)}`);
      }
      return `{${parts.join(",")}}`;
    } finally {
      stack.delete(item);
    }
  }
  if (!Array.isArray(value) && (!value || typeof value !== "object"))
    throw new CanonicalJsonError("Root must be an object or array", "$");
  return encode(value, "$", 0);
}

/** UTF-8 encoding of canonicalJson. */
export function canonicalBytes(value: CanonicalValue): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value));
}
