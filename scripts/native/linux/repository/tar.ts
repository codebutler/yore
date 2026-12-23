// The little of tar that pacman's packages and databases are made of.

const BLOCK = 512;

export interface ArchiveEntry {
  readonly path: string;
  readonly type: "file" | "folder" | "link";
  readonly mode: number;
  readonly size: number;
}

/** Hears of an entry; returns what is to have its content, null if nobody. */
type Visit = (entry: ArchiveEntry) => ((content: Buffer) => void) | null;

const textOf = (header: Buffer, from: number, length: number) => {
  const field = header.subarray(from, from + length);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? length : end).toString("utf8");
};
const numberOf = (header: Buffer, from: number, length: number) => {
  // A number too big for octal digits is written in bytes.
  if ((header[from] ?? 0) & 0x80)
    return header.subarray(from + 1, from + length).reduce((sum, each) => sum * 256 + each, 0);
  const digits = textOf(header, from, length).trim();
  if (!/^[0-7]*$/.test(digits)) throw new Error("This is no tar archive");
  return digits ? Number.parseInt(digits, 8) : 0;
};
const sumOf = (header: Buffer) =>
  header.reduce((sum, each, at) => sum + (at >= 148 && at < 156 ? 32 : each), 0);

/** `length key=value\n`, one after the other. */
function readPax(content: Buffer): Map<string, string> {
  const fields = new Map<string, string>();
  for (let at = 0; at < content.length; ) {
    const length = Number.parseInt(content.subarray(at, content.indexOf(32, at)).toString(), 10);
    const [, key, value] =
      /^\d+ ([^=]+)=([^]*)\n$/.exec(content.subarray(at, at + length).toString("utf8")) ?? [];
    if (!key || value === undefined) throw new Error("This is no tar archive");
    fields.set(key, value);
    at += length;
  }
  return fields;
}

const TYPES: Readonly<Record<string, ArchiveEntry["type"]>> = {
  "0": "file",
  "\0": "file",
  "1": "link",
  "2": "link",
  "5": "folder",
};

/** Reads an archive to its end; returns the comment of the whole, "" for none. */
export async function readArchive(
  chunks: AsyncIterable<Buffer | Uint8Array> | Iterable<Buffer | Uint8Array>,
  visit: Visit,
): Promise<string> {
  let rest = Buffer.alloc(0);
  let comment = "";
  let own = new Map<string, string>();
  let ended = false;
  /** The entry whose content comes: what has it, and how much of it (and of the
   *  room behind it) is still to come. */
  let content: {
    parts: Buffer[] | null;
    take: number;
    skip: number;
    done(all: Buffer): void;
  } | null = null;

  const header = (block: Buffer) => {
    if (block.every((each) => each === 0)) {
      ended = true;
      return;
    }
    if (numberOf(block, 148, 8) !== sumOf(block)) throw new Error("This is no tar archive");
    const flag = String.fromCharCode(block[156] ?? 0);
    const sized = own.get("size");
    const size = sized === undefined || flag === "x" ? numberOf(block, 124, 12) : Number(sized);
    const skip = (BLOCK - (size % BLOCK)) % BLOCK;
    if (flag === "x" || flag === "g") {
      content = {
        parts: [],
        take: size,
        skip,
        done(all) {
          if (flag === "x") own = readPax(all);
          else comment = readPax(all).get("comment") ?? comment;
        },
      };
      return;
    }
    const type = TYPES[flag];
    if (!type) throw new Error(`The archive has an entry of the kind ${JSON.stringify(flag)}`);
    const prefix = textOf(block, 345, 155);
    const path = own.get("path") ?? (prefix ? `${prefix}/` : "") + textOf(block, 0, 100);
    own = new Map();
    const wanted = visit({ path, type, mode: numberOf(block, 100, 8), size });
    content = { parts: wanted ? [] : null, take: size, skip, done: (all) => wanted?.(all) };
  };
  /** The content that is there; false when more of it has to come. */
  const fill = (now: NonNullable<typeof content>): boolean => {
    const part = rest.subarray(0, now.take);
    if (part.length) now.parts?.push(Buffer.from(part));
    now.take -= part.length;
    const over = Math.min(now.skip, rest.length - part.length);
    now.skip -= over;
    rest = rest.subarray(part.length + over);
    if (now.take || now.skip) return false;
    content = null;
    now.done(Buffer.concat(now.parts ?? []));
    return true;
  };

  /** One more header, or some content; false when more has to come. */
  const step = (): boolean => {
    if (content) return fill(content);
    if (ended || rest.length < BLOCK) return false;
    const first = rest.subarray(0, BLOCK);
    rest = rest.subarray(BLOCK);
    header(first);
    return true;
  };
  const isWhole = () => ended && !content;

  for await (const chunk of chunks) {
    rest = Buffer.concat([rest, chunk]);
    while (step());
  }
  if (!isWhole()) throw new Error("The archive ends in the middle");
  return comment;
}

function block(path: string, flag: string, size: number, mode: number): Buffer {
  const made = Buffer.alloc(BLOCK);
  const put = (text: string, at: number, length: number) => {
    if (Buffer.byteLength(text) > length) throw new Error(`${text} is too long for a tar archive`);
    made.write(text, at);
  };
  const octal = (value: number, length: number) => value.toString(8).padStart(length - 1, "0");
  put(path, 0, 100);
  put(octal(mode, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(size, 12), 124, 12);
  put(octal(0, 12), 136, 12);
  made.write(flag, 156);
  put("ustar\u000000", 257, 8);
  put(`${octal(sumOf(made), 7)}\0 `, 148, 8);
  return made;
}

/** An archive of `entries` (a path that ends in "/" is a folder), with a comment
 *  on the whole: as git writes the commit into one, which readers pass over. */
export function writeArchive(
  comment: string,
  entries: readonly (readonly [path: string, content: string])[],
): Buffer {
  const parts: Buffer[] = [];
  const add = (path: string, flag: string, text: string, mode: number) => {
    const content = Buffer.from(text);
    parts.push(block(path, flag, content.length, mode), content);
    parts.push(Buffer.alloc((BLOCK - (content.length % BLOCK)) % BLOCK));
  };
  const line = ` comment=${comment}\n`;
  let length = line.length + 1;
  while (String(length).length + line.length !== length) length++;
  add("pax_global_header", "g", String(length) + line, 0o644);
  for (const [path, content] of entries)
    add(path, path.endsWith("/") ? "5" : "0", content, path.endsWith("/") ? 0o755 : 0o644);
  return Buffer.concat([...parts, Buffer.alloc(2 * BLOCK)]);
}
