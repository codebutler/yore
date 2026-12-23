// D-Bus's wire format: values and messages to bytes and back.
// https://dbus.freedesktop.org/doc/dbus-specification.html
//
// A value is written by its signature: numbers as numbers, 64-bit ones as
// bigints, `s`/`o`/`g` as strings, `ay` as bytes, an array as a list, a
// struct as a list, `a{…}` as a Map, and a variant as a `Variant`. Read
// back, a variant is a `Variant` too, so its type is never lost.

export type DBusValue =
  | string
  | number
  | bigint
  | boolean
  | Uint8Array
  | Variant
  | readonly DBusValue[]
  | ReadonlyMap<DBusValue, DBusValue>;

/** A value with its type beside it (`v`). */
export class Variant {
  constructor(
    readonly signature: string,
    readonly value: DBusValue,
  ) {}
}

export const MESSAGE = { call: 1, reply: 2, error: 3, signal: 4 } as const;
/** The sender wants no reply. */
export const NO_REPLY = 1;
/** The user may be asked for a password before the answer (polkit). */
export const MAY_ASK = 4;

export interface DBusMessage {
  readonly type: number;
  readonly flags?: number;
  readonly serial: number;
  readonly path?: string;
  readonly interface?: string;
  readonly member?: string;
  readonly error?: string;
  readonly replySerial?: number;
  readonly destination?: string;
  readonly sender?: string;
  readonly signature?: string;
  readonly body?: readonly DBusValue[];
  /** How many open files came with it. An `h` is the place of one among them. */
  readonly fileCount?: number;
  /** Those files, where the connection takes them; closed once it is answered.
   *  A method that reads one for longer takes it out of here, and closes it. */
  readonly files?: number[];
}

const ALIGN: Readonly<Record<string, number>> = {
  y: 1,
  g: 1,
  v: 1,
  n: 2,
  q: 2,
  b: 4,
  i: 4,
  u: 4,
  s: 4,
  o: 4,
  a: 4,
  h: 4,
  x: 8,
  t: 8,
  d: 8,
  "(": 8,
  "{": 8,
};
/** The specification's own limit on a message. */
const MAX_MESSAGE = 128 * 1024 * 1024;

/** The end of the one complete type that starts at `at` of `signature`. */
function typeEnd(signature: string, at: number): number {
  const code = signature[at];
  if (code === "a") return typeEnd(signature, at + 1);
  if (code === "(" || code === "{") {
    const close = code === "(" ? ")" : "}";
    let next = at + 1;
    while (signature[next] !== close) {
      if (next >= signature.length) throw new TypeError(`Unclosed D-Bus type in "${signature}"`);
      next = typeEnd(signature, next);
    }
    return next + 1;
  }
  if (code === undefined || !(code in ALIGN))
    throw new TypeError(`Unknown D-Bus type "${String(code)}" in "${signature}"`);
  return at + 1;
}

/** `signature`'s complete types, one by one. */
export function splitSignature(signature: string): string[] {
  const types: string[] = [];
  for (let at = 0; at < signature.length; ) {
    const end = typeEnd(signature, at);
    types.push(signature.slice(at, end));
    at = end;
  }
  return types;
}

const alignOf = (type: string) => ALIGN[type[0] ?? ""] ?? 1;

class Writer {
  #bytes = new Uint8Array(256);
  #view = new DataView(this.#bytes.buffer);
  length = 0;

  #room(size: number): number {
    const at = this.length;
    if (at + size > this.#bytes.length) {
      const larger = new Uint8Array(Math.max(this.#bytes.length * 2, at + size));
      larger.set(this.#bytes);
      this.#bytes = larger;
      this.#view = new DataView(larger.buffer);
    }
    this.length = at + size;
    return at;
  }

  /** Room for `size` more bytes, and the view they are written through (it
   *  changes as the message grows). */
  #put(size: number): DataView {
    this.#room(size);
    return this.#view;
  }

  align(size: number): void {
    const over = this.length % size;
    if (over) this.#room(size - over);
  }

  bytes(bytes: Uint8Array): void {
    const at = this.#room(bytes.length);
    this.#bytes.set(bytes, at);
  }

  u32(value: number, at = this.#room(4)): void {
    this.#view.setUint32(at, value, true);
  }

  write(type: string, value: DBusValue): void {
    const code = type[0];
    this.align(alignOf(type));
    const wrong = (): never => {
      throw new TypeError(`A D-Bus "${type}" cannot be ${typeof value}`);
    };
    const number = () => (typeof value === "number" ? value : wrong());
    switch (code) {
      case "y":
        this.#put(1).setUint8(this.length - 1, number());
        return;
      case "n":
        this.#put(2).setInt16(this.length - 2, number(), true);
        return;
      case "q":
        this.#put(2).setUint16(this.length - 2, number(), true);
        return;
      case "i":
        this.#put(4).setInt32(this.length - 4, number(), true);
        return;
      case "u":
      case "h":
        this.u32(number());
        return;
      case "b":
        this.u32(typeof value === "boolean" ? Number(value) : wrong());
        return;
      case "d":
        this.#put(8).setFloat64(this.length - 8, number(), true);
        return;
      case "x":
        this.#put(8).setBigInt64(this.length - 8, BigInt(value as number | bigint), true);
        return;
      case "t":
        this.#put(8).setBigUint64(this.length - 8, BigInt(value as number | bigint), true);
        return;
      case "s":
      case "o":
      case "g": {
        const text = new TextEncoder().encode(typeof value === "string" ? value : wrong());
        if (code === "g") this.#put(1).setUint8(this.length - 1, text.length);
        else this.u32(text.length);
        this.bytes(text);
        this.#room(1);
        return;
      }
      case "v": {
        if (!(value instanceof Variant)) return wrong();
        this.write("g", value.signature);
        this.write(value.signature, value.value);
        return;
      }
      case "a": {
        const item = type.slice(1);
        const at = this.#room(4);
        this.align(alignOf(item));
        const start = this.length;
        if (value instanceof Uint8Array) {
          if (item !== "y") return wrong();
          this.bytes(value);
        } else if (value instanceof Map) {
          const [key = "", held = ""] = splitSignature(item.slice(1, -1));
          for (const [k, v] of value as ReadonlyMap<DBusValue, DBusValue>) {
            this.align(8);
            this.write(key, k);
            this.write(held, v);
          }
        } else if (Array.isArray(value))
          for (const each of value as readonly DBusValue[]) this.write(item, each);
        else return wrong();
        this.u32(this.length - start, at);
        return;
      }
      case "(": {
        const types = splitSignature(type.slice(1, -1));
        if (!Array.isArray(value) || value.length !== types.length) return wrong();
        types.forEach((each, i) => {
          this.write(each, (value as readonly DBusValue[])[i] as DBusValue);
        });
        return;
      }
      default:
        wrong();
    }
  }

  done(): Uint8Array {
    return this.#bytes.slice(0, this.length);
  }
}

class Reader {
  #view: DataView;
  constructor(
    readonly bytes: Uint8Array,
    readonly little: boolean,
    public at = 0,
  ) {
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  align(size: number): void {
    this.at = Math.ceil(this.at / size) * size;
  }

  #take(size: number): number {
    const at = this.at;
    this.at += size;
    if (this.at > this.bytes.length) throw new RangeError("A D-Bus message ends too soon");
    return at;
  }

  read(type: string): DBusValue {
    this.align(alignOf(type));
    const { little } = this;
    switch (type[0]) {
      case "y":
        return this.#view.getUint8(this.#take(1));
      case "n":
        return this.#view.getInt16(this.#take(2), little);
      case "q":
        return this.#view.getUint16(this.#take(2), little);
      case "i":
        return this.#view.getInt32(this.#take(4), little);
      case "u":
      case "h":
        return this.#view.getUint32(this.#take(4), little);
      case "b":
        return this.#view.getUint32(this.#take(4), little) !== 0;
      case "d":
        return this.#view.getFloat64(this.#take(8), little);
      case "x":
        return this.#view.getBigInt64(this.#take(8), little);
      case "t":
        return this.#view.getBigUint64(this.#take(8), little);
      case "s":
      case "o":
      case "g": {
        const size =
          type === "g"
            ? this.#view.getUint8(this.#take(1))
            : this.#view.getUint32(this.#take(4), little);
        const at = this.#take(size + 1);
        return new TextDecoder().decode(this.bytes.subarray(at, at + size));
      }
      case "v": {
        const signature = this.read("g") as string;
        if (splitSignature(signature).length !== 1)
          throw new TypeError(`A D-Bus variant holds one value, not "${signature}"`);
        return new Variant(signature, this.read(signature));
      }
      case "a": {
        const item = type.slice(1);
        const size = this.#view.getUint32(this.#take(4), little);
        this.align(alignOf(item));
        const end = this.at + size;
        if (end > this.bytes.length) throw new RangeError("A D-Bus array ends too soon");
        if (item === "y") return this.bytes.slice(this.#take(size), end);
        if (item.startsWith("{")) {
          const [key = "", held = ""] = splitSignature(item.slice(1, -1));
          const map = new Map<DBusValue, DBusValue>();
          while (this.at < end) {
            this.align(8);
            const k = this.read(key);
            map.set(k, this.read(held));
          }
          return map;
        }
        const list: DBusValue[] = [];
        while (this.at < end) list.push(this.read(item));
        return list;
      }
      case "(":
        return splitSignature(type.slice(1, -1)).map((each) => this.read(each));
      default:
        throw new TypeError(`Unknown D-Bus type "${type}"`);
    }
  }
}

const FIELDS = [
  [1, "o", "path"],
  [2, "s", "interface"],
  [3, "s", "member"],
  [4, "s", "error"],
  [5, "u", "replySerial"],
  [6, "s", "destination"],
  [7, "s", "sender"],
  [8, "g", "signature"],
  [9, "u", "fileCount"],
] as const;

export function encodeMessage(message: DBusMessage): Uint8Array {
  const body = new Writer();
  const types = splitSignature(message.signature ?? "");
  const values = message.body ?? [];
  if (types.length !== values.length)
    throw new TypeError(
      `${message.member ?? "A reply"}: ${String(values.length)} values for "${message.signature ?? ""}"`,
    );
  types.forEach((type, i) => {
    body.write(type, values[i] as DBusValue);
  });
  const head = new Writer();
  head.bytes(new Uint8Array([0x6c, message.type, message.flags ?? 0, 1]));
  head.u32(body.length);
  head.u32(message.serial);
  head.write(
    "a(yv)",
    FIELDS.flatMap(([code, type, name]) => {
      const value = message[name];
      return value === undefined || value === "" ? [] : [[code, new Variant(type, value)]];
    }),
  );
  head.align(8);
  head.bytes(body.done());
  return head.done();
}

/** The size of the message that starts `bytes`, or null while too little of
 *  it has come to say. */
export function messageSize(bytes: Uint8Array): number | null {
  if (bytes.length < 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const little = bytes[0] === 0x6c;
  if (!little && bytes[0] !== 0x42) throw new TypeError("Not a D-Bus message");
  const size = Math.ceil((16 + view.getUint32(12, little)) / 8) * 8 + view.getUint32(4, little);
  if (size > MAX_MESSAGE) throw new RangeError("A D-Bus message is too large");
  return size;
}

/** Cuts a stream into messages. Throws at what is none: nothing after it can be
 *  read either. */
export function messageStream(heard: (message: DBusMessage) => void): (bytes: Uint8Array) => void {
  let pending: Uint8Array[] = [];
  let held = 0;
  let need = 16;
  return (bytes) => {
    pending.push(bytes);
    held += bytes.length;
    if (held < need) return;
    let all = pending.length === 1 ? bytes : new Uint8Array(Buffer.concat(pending, held));
    for (;;) {
      const size = messageSize(all);
      need = size ?? 16;
      if (size === null || all.length < size) break;
      heard(decodeMessage(all.subarray(0, size)));
      all = all.subarray(size);
    }
    pending = all.length ? [all] : [];
    held = all.length;
  };
}

export function decodeMessage(bytes: Uint8Array): DBusMessage {
  const reader = new Reader(bytes, bytes[0] === 0x6c, 8);
  const serial = reader.read("u") as number;
  const fields: Record<string, DBusValue> = {};
  for (const field of reader.read("a(yv)") as readonly DBusValue[]) {
    const [code, value] = field as readonly DBusValue[];
    const name = FIELDS.find(([each]) => each === code)?.[2];
    if (name && value instanceof Variant) fields[name] = value.value;
  }
  reader.align(8);
  const signature = typeof fields["signature"] === "string" ? fields["signature"] : "";
  return {
    ...fields,
    type: bytes[1] ?? 0,
    flags: bytes[2] ?? 0,
    serial,
    signature,
    body: splitSignature(signature).map((type) => reader.read(type)),
  };
}
