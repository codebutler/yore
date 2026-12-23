// The Internet Printing Protocol (RFC 8010): what CUPS and every printer of
// today speak. Requests and answers as bytes, with nothing of the network.

export type IppValue = string | number | boolean | readonly [number, number];
export type IppAttributes = ReadonlyMap<string, readonly IppValue[]>;

const GROUP = { operation: 1, job: 2, end: 3, printer: 4, subscription: 6 } as const;
const TAG = {
  integer: 0x21,
  boolean: 0x22,
  enum: 0x23,
  range: 0x33,
  collection: 0x34,
  textWithLanguage: 0x35,
  nameWithLanguage: 0x36,
  endCollection: 0x37,
  text: 0x41,
  name: 0x42,
  keyword: 0x44,
  uri: 0x45,
  charset: 0x47,
  language: 0x48,
  mimeType: 0x49,
} as const;
type Tag = Exclude<
  keyof typeof TAG,
  "collection" | "endCollection" | "textWithLanguage" | "nameWithLanguage"
>;

/** An attribute of a request: its type, its name, its values. */
export type IppAttribute = readonly [Tag, string, ...IppValue[]];

export const OPERATION = {
  printJob: 0x0002,
  cancelJob: 0x0008,
  getJobAttributes: 0x0009,
  getJobs: 0x000a,
  getPrinterAttributes: 0x000b,
  createPrinterSubscriptions: 0x0016,
  renewSubscription: 0x001a,
  cancelSubscription: 0x001b,
  getDefault: 0x4001,
  getPrinters: 0x4002,
  createLocalPrinter: 0x4028,
} as const;

export interface IppRequest {
  readonly operation: number;
  /** After the charset and the language, which are always said. */
  readonly about: readonly IppAttribute[];
  readonly job?: readonly IppAttribute[];
  readonly printer?: readonly IppAttribute[];
  readonly subscription?: readonly IppAttribute[];
  readonly document?: Uint8Array;
}

export interface IppAnswer {
  readonly status: number;
  /** Why not, in the printer's words; "" where it gives none. */
  readonly message: string;
  readonly operation: IppAttributes;
  /** One for each printer, job or subscription that is told of. */
  readonly printers: readonly IppAttributes[];
  readonly jobs: readonly IppAttributes[];
  readonly subscriptions: readonly IppAttributes[];
}

const utf8 = new TextEncoder();
const LARGEST_TEXT = 1023;

/** `text` in at most `most` bytes, cut between two characters. */
function bytesOf(text: string, most: number): Uint8Array {
  const all = utf8.encode(text);
  if (all.length <= most) return all;
  let end = most;
  while (end > 0 && ((all[end] ?? 0) & 0xc0) === 0x80) end--;
  return all.subarray(0, end);
}

function valueBytes(tag: Tag, value: IppValue): Uint8Array {
  if (tag === "boolean") return Uint8Array.of(value ? 1 : 0);
  if (tag === "integer" || tag === "enum" || tag === "range") {
    const numbers = typeof value === "object" ? value : [Number(value)];
    const bytes = new DataView(new ArrayBuffer(4 * numbers.length));
    numbers.forEach((each, index) => {
      bytes.setInt32(4 * index, each);
    });
    return new Uint8Array(bytes.buffer);
  }
  return bytesOf(String(value), tag === "name" ? 255 : LARGEST_TEXT);
}

export function encodeRequest(request: IppRequest, id = 1): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const short = (value: number) => parts.push(Uint8Array.of(value >> 8, value & 0xff));
  const group = (tag: number, attributes: readonly IppAttribute[] | undefined) => {
    if (!attributes?.length) return;
    parts.push(Uint8Array.of(tag));
    for (const [type, name, ...values] of attributes)
      values.forEach((value, index) => {
        const called = utf8.encode(index ? "" : name);
        const bytes = valueBytes(type, value);
        parts.push(Uint8Array.of(TAG[type]));
        short(called.length);
        parts.push(called);
        short(bytes.length);
        parts.push(bytes);
      });
  };
  parts.push(Uint8Array.of(2, 0));
  short(request.operation);
  parts.push(Uint8Array.of(id >>> 24, (id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff));
  group(GROUP.operation, [
    ["charset", "attributes-charset", "utf-8"],
    ["language", "attributes-natural-language", "en"],
    ...request.about,
  ]);
  group(GROUP.job, request.job);
  group(GROUP.printer, request.printer);
  group(GROUP.subscription, request.subscription);
  parts.push(Uint8Array.of(GROUP.end));
  if (request.document) parts.push(request.document);
  const whole = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

export function decodeAnswer(bytes: Uint8Array): IppAnswer {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  let at = 8;
  const take = (): Uint8Array => {
    const length = view.getUint16(at);
    at += 2 + length;
    if (at > bytes.length) throw new RangeError("The answer of the printer is cut off");
    return bytes.subarray(at - length, at);
  };
  if (bytes.length < 9) throw new RangeError("The answer of the printer is cut off");
  const valueOf = (tag: number, value: Uint8Array): IppValue | null => {
    const inside = new DataView(value.buffer, value.byteOffset, value.byteLength);
    if ((tag === TAG.integer || tag === TAG.enum) && value.length === 4) return inside.getInt32(0);
    if (tag === TAG.boolean) return value[0] === 1;
    if (tag === TAG.range && value.length === 8) return [inside.getInt32(0), inside.getInt32(4)];
    // The language before the text is not told.
    if ((tag === TAG.textWithLanguage || tag === TAG.nameWithLanguage) && value.length >= 4) {
      const from = 2 + inside.getUint16(0);
      return text.decode(value.subarray(from + 2));
    }
    return tag >= 0x41 && tag <= 0x49 ? text.decode(value) : null;
  };
  const groups: { readonly tag: number; readonly held: Map<string, IppValue[]> }[] = [];
  /** How deep in a collection: what is inside is not told. */
  let depth = 0;
  let values: IppValue[] = [];
  while (at < bytes.length) {
    const tag = view.getUint8(at++);
    if (tag === GROUP.end) break;
    if (tag < 0x10) {
      groups.push({ tag, held: new Map() });
      depth = 0;
      continue;
    }
    const name = text.decode(take());
    const value = take();
    if (tag === TAG.endCollection) {
      depth--;
      continue;
    }
    if (depth === 0 && name) {
      values = [];
      groups.at(-1)?.held.set(name, values);
    }
    if (tag === TAG.collection) depth++;
    else if (depth === 0) {
      const read = valueOf(tag, value);
      if (read !== null) values.push(read);
    }
  }
  const all = (wanted: number) => groups.filter(({ tag }) => tag === wanted).map((g) => g.held);
  const operation: IppAttributes = all(GROUP.operation)[0] ?? new Map();
  return {
    status: view.getUint16(2),
    message: textOf(operation, "status-message"),
    operation,
    printers: all(GROUP.printer),
    jobs: all(GROUP.job),
    subscriptions: all(GROUP.subscription),
  };
}

/** The first value of an attribute, as text; "" where there is none. */
export function textOf(attributes: IppAttributes, name: string): string {
  const value = attributes.get(name)?.[0];
  return typeof value === "string" ? value : "";
}

export function numberOf(attributes: IppAttributes, name: string): number | null {
  const value = attributes.get(name)?.[0];
  return typeof value === "number" ? value : null;
}

/** Every value of an attribute that is text. */
export function textsOf(attributes: IppAttributes, name: string): readonly string[] {
  return (attributes.get(name) ?? []).filter((each) => typeof each === "string");
}
