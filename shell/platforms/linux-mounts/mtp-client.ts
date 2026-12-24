// What cameras and phones speak on their cable: PTP (PIMA 15740), and MTP, which
// is Android's and stands on it. One question at a time: a command, perhaps
// bytes one way or the other, and an answer.
import { YoreError } from "../../../sdk/std/errors.ts";

/** The device's two pipes (usb/bulk.c). */
export interface Pipes {
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: (() => void) | null;
  /** Resolves once it is taken; `ends`: a message does with it. */
  send(piece: Uint8Array, ends: boolean): Promise<void>;
  close(): void;
}

export const OP = {
  deviceInfo: 0x1001,
  openSession: 0x1002,
  closeSession: 0x1003,
  storages: 0x1004,
  storageInfo: 0x1005,
  handles: 0x1007,
  objectInfo: 0x1008,
  object: 0x1009,
  remove: 0x100b,
  sendObjectInfo: 0x100c,
  sendObject: 0x100d,
  /** With a start of 32 bits. */
  part: 0x101b,
  propertyValue: 0x9803,
  setPropertyValue: 0x9804,
  propertyList: 0x9805,
  /** Android's, with a start of 64. */
  part64: 0x95c1,
} as const;

const PROPERTY = { format: 0xdc02, size: 0xdc04, name: 0xdc07, modified: 0xdc09 };
const FOLDER = 0x3001;
const UNDEFINED = 0x3000;
const ALL = 0xffffffff;
const HEADER = 12;
const TYPE = { command: 1, data: 2, response: 3 };
const OK = 0x2001;
const IS_OPEN = 0x201e;
const CODES: Readonly<Record<number, readonly [string, string]>> = {
  0x2005: ["ENOTSUP", "The device can’t do this"],
  0x2009: ["ENOENT", "It is no longer on the device"],
  0x200c: ["ENOSPC", "The device is full"],
  0x200d: ["EROFS", "This can’t be changed on the device"],
  0x200e: ["EROFS", "The device’s storage is read-only"],
  0x200f: ["EACCES", "The device doesn’t allow this"],
  0x2013: ["ENODEV", "The device’s storage is not available"],
  0x2019: ["EBUSY", "The device is busy. Try again"],
};

const PIECE = 64 * 1024;
/** Nothing said, and nothing taken, for so long: it is not there. */
const SILENT_MS = 9000;
/** A phone writes down what it was sent before it answers. */
const KEPT_MS = 60_000;
const MOST_SAID = 64 * 1024 * 1024;
/** Of a file that can only be had whole: it is in memory for a moment. */
const MOST_WHOLE = 1024 * 1024 * 1024;

/** Reads a device's answer; past its end it fails. */
class Reader {
  #at = 0;
  readonly #view: DataView;
  constructor(bytes: Uint8Array) {
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }
  u8(): number {
    return this.#view.getUint8(this.#at++);
  }
  u16(): number {
    this.#at += 2;
    return this.#view.getUint16(this.#at - 2, true);
  }
  u32(): number {
    this.#at += 4;
    return this.#view.getUint32(this.#at - 4, true);
  }
  u64(): number {
    this.#at += 8;
    return Number(this.#view.getBigUint64(this.#at - 8, true));
  }
  pass(count: number): void {
    this.#at += count;
  }
  text(): string {
    const units = Array.from({ length: this.u8() }, () => this.u16());
    return String.fromCharCode(...units).split("\0")[0] ?? "";
  }
  many(each: () => number): number[] {
    const count = this.u32();
    if (count > this.#view.byteLength) throw new RangeError("cut off");
    return Array.from({ length: count }, each);
  }
  /** A property's value, whatever its type; null for one that is passed over. */
  value(type: number): number | string | null {
    if (type === 0xffff) return this.text();
    const sizes = [0, 1, 1, 2, 2, 4, 4, 8, 8, 16, 16];
    const size = sizes[type & 0xff];
    if (!size) throw new RangeError("a property of no known type");
    if (type & 0x4000) {
      this.pass(this.u32() * size);
      return null;
    }
    if (size === 1) return this.u8();
    if (size === 2) return this.u16();
    if (size === 4) return this.u32();
    if (size === 8) return this.u64();
    this.pass(size);
    return null;
  }
}

class Writer {
  readonly #bytes: number[] = [];
  u16(value: number): this {
    this.#bytes.push(value & 0xff, (value >>> 8) & 0xff);
    return this;
  }
  u32(value: number): this {
    return this.u16(value & 0xffff).u16(value >>> 16);
  }
  text(value: string): this {
    if (!value) {
      this.#bytes.push(0);
      return this;
    }
    this.#bytes.push(value.length + 1);
    for (let i = 0; i < value.length; i++) this.u16(value.charCodeAt(i));
    return this.u16(0);
  }
  done(): Uint8Array {
    return Uint8Array.from(this.#bytes);
  }
}

/** `20240131T235959`, by the device's clock on the wall. */
export function readTime(said: string): number {
  const [, year, month, day, hour, minute, second, zone] =
    /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(?:\.\d+)?(Z|[+-]\d{4})?/.exec(said) ?? [];
  if (!year) return 0;
  const parts = [year, month, day, hour, minute, second].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  parts[1]--;
  if (!zone) return new Date(...parts).getTime() || 0;
  const off =
    zone === "Z" ? 0 : Number(zone.slice(0, 3)) * 60 + Number(zone.slice(0, 1) + zone.slice(3));
  return Date.UTC(...parts) - off * 60_000 || 0;
}
const writeTime = (at: number): string => {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return (
    `${String(date.getFullYear())}${two(date.getMonth() + 1)}${two(date.getDate())}T` +
    `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
  );
};

export interface MtpObject {
  readonly handle: number;
  readonly name: string;
  readonly isFolder: boolean;
  readonly size: number;
  readonly modifiedAt: number;
}
export interface MtpStorage {
  readonly id: number;
  readonly name: string;
  readonly readOnly: boolean;
  readonly total: number;
  readonly free: number;
}

interface Bytes {
  readonly length: number;
  readonly pieces: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
}
interface Answer {
  readonly says: readonly number[];
  readonly data: Uint8Array;
}

export class MtpClient {
  readonly #pipes: Pipes;
  readonly #silent: number;
  #ended: Error | null = null;
  #last: Promise<unknown> = Promise.resolve();
  #transaction = 0;
  /** What came of a message that is not all here. */
  #parts: Uint8Array[] = [];
  #length = 0;
  #waiting: {
    readonly id: number;
    /** The longest message there may be. */
    readonly most: number;
    data: Uint8Array;
    alive(): void;
    resolve(code: number, says: readonly number[]): void;
    reject(error: Error): void;
  } | null = null;
  #can: ReadonlySet<number> = new Set();
  /** `propertyList` failed once: it is asked no more. */
  #hasLists = true;

  private constructor(pipes: Pipes, silent: number) {
    this.#pipes = pipes;
    this.#silent = silent;
    pipes.onData = (bytes) => {
      this.#waiting?.alive();
      this.#parts.push(bytes);
      this.#length += bytes.length;
      try {
        this.#take();
      } catch (error) {
        this.close(
          new YoreError("The device sent an answer that Yore can’t read", "EIO", { cause: error }),
        );
      }
    };
    pipes.onClose = () => {
      this.close(new YoreError("It was unplugged", "ENOTCONN"));
    };
  }

  static async open(pipes: Pipes, silent = SILENT_MS): Promise<MtpClient> {
    const client = new MtpClient(pipes, silent);
    try {
      const { data } = await client.#ask(OP.deviceInfo, []);
      const about = new Reader(data);
      about.pass(8);
      about.text();
      about.u16();
      client.#can = new Set(about.many(() => about.u16()));
      await client.#ask(OP.openSession, [1]).catch((error: unknown) => {
        // One that was not closed the last time goes on.
        if (!(error instanceof MtpRefusal && error.status === IS_OPEN)) throw error;
      });
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  get isOver(): boolean {
    return this.#ended !== null;
  }
  /** Why it ended, which may be while something is awaited. */
  #why(): Error | null {
    return this.#ended;
  }
  can(operation: number): boolean {
    return this.#can.has(operation);
  }

  close(why: Error = new YoreError("The device was disconnected", "ENOTCONN")): void {
    if (this.#ended) return;
    this.#ended = why;
    this.#pipes.onData = null;
    this.#pipes.onClose = null;
    this.#pipes.close();
    this.#waiting?.reject(why);
  }

  /** Ends the session, and lets the device go. */
  async end(): Promise<void> {
    if (!this.#ended) await this.#ask(OP.closeSession, []).catch(() => {});
    this.close();
  }

  #take(): void {
    while (this.#length >= HEADER) {
      if ((this.#parts[0]?.length ?? 0) < HEADER) this.#parts = [Buffer.concat(this.#parts)];
      const first = this.#parts[0] ?? new Uint8Array(HEADER);
      const head = new DataView(first.buffer, first.byteOffset, HEADER);
      const length = head.getUint32(0, true);
      if (length < HEADER || length > (this.#waiting?.most ?? MOST_SAID))
        throw new RangeError(`${String(length)} bytes`);
      if (this.#length < length) return;
      const all = this.#parts.length > 1 ? Buffer.concat(this.#parts) : first;
      this.#parts = all.length > length ? [all.subarray(length)] : [];
      this.#length -= length;
      const waiting = this.#waiting;
      // Of a question that was given up before this program ran.
      if (!waiting || head.getUint32(8, true) !== waiting.id) continue;
      const body = all.subarray(HEADER, length);
      const type = head.getUint16(4, true);
      if (type === TYPE.data) waiting.data = body;
      else if (type === TYPE.response) {
        const says = new Reader(body);
        waiting.resolve(
          head.getUint16(6, true),
          Array.from({ length: body.length >> 2 }, () => says.u32()),
        );
      }
    }
  }

  async #message(type: number, code: number, id: number, body: Bytes): Promise<void> {
    const head = new Uint8Array(HEADER);
    const view = new DataView(head.buffer);
    view.setUint32(0, Math.min(HEADER + body.length, ALL), true);
    view.setUint16(4, type, true);
    view.setUint16(6, code, true);
    view.setUint32(8, id, true);
    // Full pieces only, but for the last.
    let held = new Uint8Array(PIECE);
    let have = HEADER;
    held.set(head);
    let left = body.length;
    for await (const each of body.pieces) {
      for (let at = 0; at < each.length; ) {
        if (have === PIECE) {
          await this.#pipes.send(held, false);
          this.#waiting?.alive();
          held = new Uint8Array(PIECE);
          have = 0;
        }
        const some = each.subarray(at, at + PIECE - have);
        held.set(some, have);
        have += some.length;
        at += some.length;
        left -= some.length;
      }
    }
    if (left !== 0) throw new YoreError("The file changed while it was copied. Try again", "EIO");
    await this.#pipes.send(held.subarray(0, have), true);
    this.#waiting?.alive();
  }

  #ask(
    code: number,
    parameters: readonly number[],
    data: Bytes | null = null,
    { within = this.#silent, most = MOST_SAID }: { within?: number; most?: number } = {},
  ): Promise<Answer> {
    const asked = this.#last.then(() => this.#askNow(code, parameters, data, within, most));
    this.#last = asked.catch(() => {});
    return asked;
  }

  async #askNow(
    code: number,
    parameters: readonly number[],
    data: Bytes | null,
    within: number,
    most: number,
  ): Promise<Answer> {
    if (this.#ended) throw this.#ended;
    const id = code === OP.openSession || code === OP.deviceInfo ? 0 : ++this.#transaction;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = new Promise<Answer>((resolve, reject) => {
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          // There is no telling what it says next: it is begun anew.
          this.close(
            new YoreError(
              "The device isn’t responding. Try again, or unplug it and plug it in",
              "ETIMEDOUT",
            ),
          );
        }, within);
      };
      const waiting = {
        id,
        most,
        data: new Uint8Array(0),
        alive,
        resolve(status: number, says: readonly number[]) {
          if (status === OK) resolve({ says, data: waiting.data });
          else reject(new MtpRefusal(status));
        },
        reject,
      };
      this.#waiting = waiting;
      alive();
    });
    // Heard below, after what is awaited first.
    answered.catch(() => {});
    try {
      const said = new Writer();
      for (const each of parameters) said.u32(each);
      const command = said.done();
      await this.#message(TYPE.command, code, id, { length: command.length, pieces: [command] });
      // (One that refuses says so after the bytes, too.)
      if (data) await this.#message(TYPE.data, code, id, data);
      return await answered;
    } catch (error) {
      // Half a message is no message: the next would be taken for its rest.
      if (data && !(error instanceof MtpRefusal) && !this.#why())
        this.close(error instanceof Error ? error : new Error(String(error)));
      throw (error instanceof MtpRefusal ? null : this.#why()) ?? error;
    } finally {
      clearTimeout(timer);
      this.#waiting = null;
    }
  }

  async storages(): Promise<MtpStorage[]> {
    const ids = new Reader((await this.#ask(OP.storages, [])).data);
    const all: MtpStorage[] = [];
    for (const id of ids.many(() => ids.u32())) {
      // A slot with no card in it.
      if (!(id & 0xffff)) continue;
      const about = new Reader((await this.#ask(OP.storageInfo, [id])).data);
      about.pass(4);
      const access = about.u16();
      const [total, free] = [about.u64(), about.u64()];
      about.u32();
      const [description, label] = [about.text(), about.text()];
      all.push({ id, name: description || label, readOnly: access !== 0, total, free });
    }
    return all;
  }

  /** The numbers of what is in a folder; `null`: at the storage's top. */
  async handles(storage: number, folder: number | null): Promise<number[]> {
    const said = new Reader((await this.#ask(OP.handles, [storage, 0, folder ?? ALL])).data);
    return said.many(() => said.u32());
  }

  async about(handle: number): Promise<MtpObject> {
    const said = new Reader((await this.#ask(OP.objectInfo, [handle])).data);
    said.u32();
    const format = said.u16();
    said.u16();
    let size = said.u32();
    said.pass(2 + 4 * 6);
    said.pass(4 + 2 + 4 + 4);
    const name = said.text();
    const [taken, changed] = [said.text(), said.text()];
    // It says so of all from 4 GB on.
    if (size === ALL && this.can(OP.propertyValue))
      size = new Reader((await this.#ask(OP.propertyValue, [handle, PROPERTY.size])).data).u64();
    return {
      handle,
      name,
      isFolder: format === FOLDER,
      size,
      modifiedAt: readTime(changed) || readTime(taken),
    };
  }

  /** All of a folder at once, where the device can say that. */
  async allIn(folder: number): Promise<MtpObject[] | null> {
    if (!this.#hasLists || !this.can(OP.propertyList)) return null;
    let data: Uint8Array;
    try {
      ({ data } = await this.#ask(OP.propertyList, [folder, 0, ALL, 0, 1]));
    } catch (error) {
      if (!(error instanceof MtpRefusal)) throw error;
      this.#hasLists = false;
      return null;
    }
    const said = new Reader(data);
    const all = new Map<number, Map<number, number | string | null>>();
    for (let left = said.u32(); left > 0; left--) {
      const handle = said.u32();
      const property = said.u16();
      const value = said.value(said.u16());
      const known = all.get(handle) ?? new Map<number, number | string | null>();
      known.set(property, value);
      all.set(handle, known);
    }
    // (The folder itself may be among them.)
    all.delete(folder);
    return Array.from(all, ([handle, known]) => ({
      handle,
      name: String(known.get(PROPERTY.name) ?? ""),
      isFolder: known.get(PROPERTY.format) === FOLDER,
      size: Number(known.get(PROPERTY.size) ?? 0),
      modifiedAt: readTime(String(known.get(PROPERTY.modified) ?? "")),
    }));
  }

  /** Whether a file can be read from anywhere in it. */
  canReadParts(size: number): boolean {
    return this.can(OP.part64) || (this.can(OP.part) && size <= ALL);
  }
  async readPart(handle: number, at: number, count: number): Promise<Uint8Array> {
    const { data } = this.can(OP.part64)
      ? await this.#ask(OP.part64, [handle, at % 2 ** 32, Math.floor(at / 2 ** 32), count])
      : await this.#ask(OP.part, [handle, at, count]);
    if (data.length > count)
      throw new YoreError("The device sent an answer that Yore can’t read", "EIO");
    return data;
  }
  /** All of it. */
  async readAll(handle: number): Promise<Uint8Array> {
    return (await this.#ask(OP.object, [handle], null, { most: MOST_WHOLE })).data;
  }

  /** Makes a file of `bytes`, or a folder without; resolves with its number. */
  async make(
    storage: number,
    folder: number | null,
    name: string,
    bytes: (Bytes & { readonly modifiedAt: number }) | null,
  ): Promise<number> {
    const size = bytes?.length ?? 0;
    const about = new Writer()
      .u32(storage)
      .u16(bytes ? UNDEFINED : FOLDER)
      .u16(0);
    about.u32(size).u16(0);
    for (let i = 0; i < 6; i++) about.u32(0);
    about
      .u32(folder ?? 0)
      .u16(bytes ? 0 : 1)
      .u32(0)
      .u32(0);
    about
      .text(name)
      .text("")
      .text(bytes ? writeTime(bytes.modifiedAt) : "")
      .text("");
    const said = about.done();
    const { says } = await this.#ask(OP.sendObjectInfo, [storage, folder ?? ALL], {
      length: said.length,
      pieces: [said],
    });
    const handle = says[2] ?? 0;
    if (!bytes) return handle;
    try {
      await this.#ask(OP.sendObject, [], bytes, { within: KEPT_MS });
    } catch (error) {
      if (!this.#ended) await this.remove(handle).catch(() => {});
      throw error;
    }
    return handle;
  }
  async remove(handle: number): Promise<void> {
    await this.#ask(OP.remove, [handle, 0]);
  }
  async rename(handle: number, name: string): Promise<void> {
    const said = new Writer().text(name).done();
    await this.#ask(OP.setPropertyValue, [handle, PROPERTY.name], {
      length: said.length,
      pieces: [said],
    });
  }
}

export class MtpRefusal extends YoreError {
  constructor(readonly status: number) {
    const [code, message] = CODES[status] ?? [
      "EIO",
      `The device reported an error (0x${status.toString(16)})`,
    ];
    super(message, code);
  }
}
