/**
 * Deterministic JSON for signed records and content addresses. Object keys are
 * sorted recursively using JavaScript's UTF-16 order; numbers use JSON's
 * spelling. Undefined object properties are omitted. Values JSON would lose
 * are rejected so a signer and verifier cannot disagree about their meaning.
 *
 * @example
 * ```wren
 * import "std/canonical" for Canonical
 * System.print(Canonical.json({"b": 1, "a": [true, null]})) //> {"a":[true,null],"b":1}
 * ```
 *
 * @example
 * ```ts
 * import { canonicalJson } from "../../sdk/std/canonical.ts";
 * const message = canonicalJson({ b: 1, a: [true, null] });
 * // message is '{"a":[true,null],"b":1}'
 * ```
 *
 * @wren-service
 * @wren-thread vm
 */

import type { CanonicalValue } from "./json-value.ts";
import { CanonicalJsonError } from "./canonical/internal/error.ts";

const keyPath = (path: string, key: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;

/**
 * Encode an object or array as deterministic JSON text.
 *
 * @wren-name json
 */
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
            throw new CanonicalJsonError("Sparse array", `${path}[${String(i)}]`);
          parts.push(encode(item[i], `${path}[${String(i)}]`, depth + 1));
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

/**
 * UTF-8 encoding of canonicalJson for TypeScript signing and hashing.
 *
 * @wren-ts-only Wren signs the UTF-8 bytes of Canonical.json directly; TypeScript needs a byte
 * array helper.
 */
export function canonicalBytes(value: CanonicalValue): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value));
}
