// Versioned tree encoding for native persistence. Unsupported values fail before
// the caller writes a record; no JSON coercion of bytes or undefined values.
const FORMAT = "yore-native-value-v1";

function invalid(message: string): never {
  throw new TypeError(`Portable native value: ${message}`);
}

function dataProperty(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !("value" in descriptor))
    invalid("accessors and sparse arrays are unsupported");
  return descriptor.value;
}

function encodeValue(value: unknown, seen: Set<object>): unknown[] {
  if (value === undefined) return ["undefined"];
  if (value === null) return ["null"];
  if (typeof value === "string") return ["string", value];
  if (typeof value === "boolean") return ["boolean", value];
  if (typeof value === "number") {
    if (Number.isNaN(value)) return ["number", "nan"];
    if (value === Infinity) return ["number", "+infinity"];
    if (value === -Infinity) return ["number", "-infinity"];
    if (Object.is(value, -0)) return ["number", "-zero"];
    return ["number", value];
  }
  if (typeof value !== "object") invalid(`unsupported ${typeof value}`);
  if (seen.has(value)) invalid("shared or cyclic objects are unsupported");
  seen.add(value);
  if (Object.getOwnPropertySymbols(value).length) invalid("symbol properties are unsupported");
  if (value instanceof Uint8Array) {
    const names = Object.getOwnPropertyNames(value);
    if (names.length !== value.length || names.some((name, index) => name !== String(index)))
      invalid("additional byte-array properties are unsupported");
    return ["bytes", Array.from(value)];
  }
  if (Array.isArray(value)) {
    if (
      Object.getOwnPropertyNames(value).length !== value.length + 1 ||
      Object.keys(value).length !== value.length
    )
      invalid("sparse arrays and additional array properties are unsupported");
    const items: unknown[] = [];
    for (let index = 0; index < value.length; index++)
      items.push(encodeValue(dataProperty(value, String(index)), seen));
    return ["array", items];
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid("unsupported object prototype");
  const names = Object.getOwnPropertyNames(value);
  if (names.length !== Object.keys(value).length)
    invalid("non-enumerable record properties are unsupported");
  const entries: unknown[] = [];
  for (const key of names) entries.push([key, encodeValue(dataProperty(value, key), seen)]);
  return [prototype === null ? "null-record" : "record", entries];
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) invalid("malformed encoded array");
  return value;
}

function decodeValue(encoded: unknown): unknown {
  const value = array(encoded);
  const kind = value[0];
  if (kind === "undefined" || kind === "null") {
    if (value.length !== 1) invalid("malformed scalar");
    return kind === "null" ? null : undefined;
  }
  if (value.length !== 2) invalid("malformed value");
  const body = value[1];
  if (kind === "string") {
    if (typeof body !== "string") invalid("malformed string");
    return body;
  }
  if (kind === "boolean") {
    if (typeof body !== "boolean") invalid("malformed boolean");
    return body;
  }
  if (kind === "number") {
    if (typeof body === "number" && Number.isFinite(body)) return body;
    if (body === "nan") return NaN;
    if (body === "+infinity") return Infinity;
    if (body === "-infinity") return -Infinity;
    if (body === "-zero") return -0;
    invalid("malformed number");
  }
  if (kind === "bytes") {
    const items = array(body);
    const bytes = new Uint8Array(items.length);
    for (let index = 0; index < items.length; index++) {
      const byte = items[index];
      if (typeof byte !== "number" || !Number.isInteger(byte) || byte < 0 || byte > 255)
        invalid("malformed byte");
      bytes[index] = byte;
    }
    return bytes;
  }
  if (kind === "array") return array(body).map(decodeValue);
  if (kind === "record" || kind === "null-record") {
    const record: Record<string, unknown> =
      kind === "null-record" ? (Object.create(null) as Record<string, unknown>) : {};
    const keys = new Set<string>();
    for (const item of array(body)) {
      const entry = array(item);
      const key = entry[0];
      if (entry.length !== 2 || typeof key !== "string" || keys.has(key))
        invalid("malformed record key");
      keys.add(key);
      Object.defineProperty(record, key, {
        value: decodeValue(entry[1]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return record;
  }
  invalid("unknown value tag");
}

export function encodePortableValue(value: unknown): Uint8Array {
  const wire = [FORMAT, encodeValue(value, new Set<object>())];
  return new TextEncoder().encode(JSON.stringify(wire));
}

export function decodePortableValue(bytes: Uint8Array): unknown {
  const wire = array(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  if (wire.length !== 2 || wire[0] !== FORMAT) invalid("unsupported encoding version");
  return decodeValue(wire[1]);
}
