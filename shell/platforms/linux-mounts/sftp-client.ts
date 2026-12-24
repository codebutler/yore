// SFTP, version 3, as OpenSSH's server speaks it: draft-ietf-secsh-filexfer-02
// and the extensions in OpenSSH's PROTOCOL file. The bytes go through whatever
// `stream` is (ssh.ts: a running `ssh`), and several requests are under way at
// once, each answered under its number.
import { YoreError } from "../../../sdk/std/errors.ts";
import type { RemoteFile } from "./link.ts";

export interface ByteStream {
  onData: ((bytes: Uint8Array) => void) | null;
  /** Told once, with why. */
  onClose: ((why: Error) => void) | null;
  send(bytes: Uint8Array): void;
  close(): void;
}

const ASK = {
  init: 1,
  open: 3,
  close: 4,
  read: 5,
  write: 6,
  lstat: 7,
  setstat: 9,
  fsetstat: 10,
  opendir: 11,
  readdir: 12,
  remove: 13,
  mkdir: 14,
  rmdir: 15,
  realpath: 16,
  stat: 17,
  rename: 18,
  readlink: 19,
  extended: 200,
} as const;
const SAY = { version: 2, status: 101, handle: 102, data: 103, name: 104, attrs: 105, more: 201 };
const OK = 0;
const EOF = 1;
/** By the number of its status; the rest is EIO. */
const CODES: Readonly<Record<number, string>> = {
  2: "ENOENT",
  3: "EACCES",
  6: "ENOTCONN",
  7: "ENOTCONN",
  8: "ENOTSUP",
};
/** SSH_FX_FAILURE: it could be anything. */
const FAILURE = "EIO";

const OPEN = { read: 1, write: 2, create: 8, exclusive: 0x20 };
const HAS = { size: 1, owner: 2, mode: 4, times: 8, extended: 0x80000000 };

/** What every server takes in one request. */
const PART = 32 * 1024;
const MOST_ANSWER = 1024 * 1024;
const MOST_AT_ONCE = 32;
const MOST_LISTED = 1_000_000;

export interface SftpFacts {
  readonly kind: "file" | "folder" | "link" | "other";
  readonly size: number;
  readonly modifiedAt: number;
  /** The rights in its mode; null where it says none. */
  readonly mode: number | null;
}

const utf8 = new TextEncoder();
/** A name that is no UTF-8 cannot be said back: it fails. */
const named = new TextDecoder("utf-8", { fatal: true });
const loose = new TextDecoder();

class Writer {
  readonly #parts: Uint8Array[] = [];
  u32(value: number): this {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value);
    this.#parts.push(bytes);
    return this;
  }
  u64(value: number): this {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigUint64(0, BigInt(value));
    this.#parts.push(bytes);
    return this;
  }
  bytes(value: Uint8Array): this {
    this.u32(value.length);
    this.#parts.push(value);
    return this;
  }
  text(value: string): this {
    return this.bytes(utf8.encode(value));
  }
  done(): Uint8Array {
    return Buffer.concat(this.#parts);
  }
}

/** Reads what a server said; past its end it fails. */
class Reader {
  #at = 0;
  readonly #view: DataView;
  constructor(readonly held: Uint8Array) {
    this.#view = new DataView(held.buffer, held.byteOffset, held.length);
  }
  get isAtEnd(): boolean {
    return this.#at >= this.held.length;
  }
  u32(): number {
    const value = this.#view.getUint32(this.#at);
    this.#at += 4;
    return value;
  }
  u64(): number {
    const value = Number(this.#view.getBigUint64(this.#at));
    this.#at += 8;
    return value;
  }
  bytes(): Uint8Array {
    const length = this.u32();
    if (this.#at + length > this.held.length) throw new RangeError("cut off");
    this.#at += length;
    return this.held.subarray(this.#at - length, this.#at);
  }
  facts(): SftpFacts {
    const has = this.u32();
    const size = has & HAS.size ? this.u64() : 0;
    if (has & HAS.owner) {
      this.u32();
      this.u32();
    }
    const mode = has & HAS.mode ? this.u32() : null;
    let modified = 0;
    if (has & HAS.times) {
      this.u32();
      modified = this.u32();
    }
    if ((has & HAS.extended) !== 0)
      for (let left = this.u32(); left > 0; left--) {
        this.bytes();
        this.bytes();
      }
    const KINDS: Readonly<Record<number, SftpFacts["kind"]>> = {
      0o040000: "folder",
      0o120000: "link",
      0o100000: "file",
    };
    return {
      kind: mode === null ? "file" : (KINDS[mode & 0o170000] ?? "other"),
      size,
      modifiedAt: modified * 1000,
      mode,
    };
  }
}

interface Answer {
  readonly type: number;
  readonly body: Reader;
}

export class SftpClient {
  readonly #stream: ByteStream;
  readonly #timeoutMs: number;
  readonly #waiting = new Map<
    number,
    { resolve(answer: Answer): void; reject(error: Error): void }
  >();
  readonly #turns: (() => void)[] = [];
  readonly #can = new Set<string>();
  #next = 1;
  #held: Uint8Array[] = [];
  #length = 0;
  #ended: Error | null = null;
  #heardAt = 0;
  #started: { resolve(): void; reject(error: Error): void } | null = null;

  private constructor(stream: ByteStream, timeoutMs: number) {
    this.#stream = stream;
    this.#timeoutMs = timeoutMs;
    stream.onData = (bytes) => {
      this.#heardAt = Date.now();
      try {
        this.#hear(bytes);
      } catch (error) {
        this.close(
          new YoreError("The server sent an answer that Yore can’t read", "EIO", { cause: error }),
        );
      }
    };
    stream.onClose = (why) => {
      this.close(why);
    };
  }

  /** Speaks SFTP over `stream`. How long the server may take to begin is the
   *  caller's to say: the user may be asked for something first. */
  static async open(stream: ByteStream, timeoutMs: number): Promise<SftpClient> {
    const client = new SftpClient(stream, timeoutMs);
    const started = new Promise<void>((resolve, reject) => {
      client.#started = { resolve, reject };
    });
    client.#send(ASK.init, new Writer().u32(3).done());
    await started;
    return client;
  }

  get isOver(): boolean {
    return this.#ended !== null;
  }

  close(why: Error = new YoreError("The connection was closed", "ENOTCONN")): void {
    if (this.#ended) return;
    this.#ended = why;
    this.#stream.onData = null;
    this.#stream.onClose = null;
    this.#stream.close();
    this.#started?.reject(why);
    for (const each of Array.from(this.#waiting.values())) each.reject(why);
    for (const go of this.#turns.splice(0)) go();
  }

  #send(type: number, body: Uint8Array): void {
    const head = new Uint8Array(5);
    new DataView(head.buffer).setUint32(0, body.length + 1);
    head[4] = type;
    this.#stream.send(Buffer.concat([head, body]));
  }

  #hear(bytes: Uint8Array): void {
    this.#held.push(bytes);
    this.#length += bytes.length;
    while (this.#length >= 5) {
      if ((this.#held[0]?.length ?? 0) < 5) this.#held = [Buffer.concat(this.#held)];
      const first = this.#held[0] ?? new Uint8Array(5);
      const need = new DataView(first.buffer, first.byteOffset, 4).getUint32(0) + 4;
      if (need < 5 || need > MOST_ANSWER)
        throw new RangeError(`an answer of ${String(need)} bytes`);
      if (this.#length < need) return;
      const all = this.#held.length > 1 ? Buffer.concat(this.#held) : first;
      this.#held = all.length > need ? [all.subarray(need)] : [];
      this.#length -= need;
      this.#take(all[4] ?? 0, new Reader(all.subarray(5, need)));
    }
  }

  #take(type: number, body: Reader): void {
    if (type === SAY.version) {
      if (body.u32() < 3) throw new RangeError("it is too old");
      try {
        while (!body.isAtEnd)
          this.#can.add(`${loose.decode(body.bytes())} ${loose.decode(body.bytes())}`);
      } catch {
        // Cut off: what came before it counts.
      }
      this.#started?.resolve();
      this.#started = null;
      return;
    }
    this.#waiting.get(body.u32())?.resolve({ type, body });
  }

  async #ask(type: number, body: Writer): Promise<Answer> {
    while (this.#waiting.size >= MOST_AT_ONCE && !this.#ended)
      await new Promise<void>((go) => this.#turns.push(go));
    if (this.#ended) throw this.#ended;
    const id = this.#next;
    this.#next = id === 0xffffffff ? 1 : id + 1;
    const since = Date.now();
    return new Promise((resolve, reject) => {
      const end = () => {
        clearTimeout(timer);
        this.#waiting.delete(id);
        this.#turns.shift()?.();
      };
      const timer = setTimeout(() => {
        const late = new YoreError("The server isn’t responding. Try again", "ETIMEDOUT");
        end();
        reject(late);
        // It said nothing at all meanwhile: whoever asks next connects anew.
        if (this.#heardAt < since) this.close(late);
      }, this.#timeoutMs);
      this.#waiting.set(id, {
        resolve: (answer) => {
          end();
          resolve(answer);
        },
        reject: (error) => {
          end();
          reject(error);
        },
      });
      this.#send(type, Buffer.concat([new Writer().u32(id).done(), body.done()]));
    });
  }

  /** An answer of the kind that was asked for; null at an end. */
  async #get(want: number, type: number, body: Writer): Promise<Reader | null> {
    const answer = await this.#ask(type, body);
    if (answer.type === want && want !== SAY.status) return answer.body;
    if (answer.type !== SAY.status)
      throw new YoreError("The server sent an answer that Yore can’t read", "EIO");
    const status = answer.body.u32();
    if (status === EOF) return null;
    if (status === OK && want === SAY.status) return answer.body;
    let said = "";
    try {
      said = loose.decode(answer.body.bytes());
    } catch {
      // It need not say more.
    }
    throw new YoreError(
      said || `The server reported an error (${String(status)})`,
      CODES[status] ?? FAILURE,
    );
  }
  async #need(want: number, type: number, body: Writer): Promise<Reader> {
    const answer = await this.#get(want, type, body);
    if (!answer) throw new YoreError("The server sent an answer that Yore can’t read", "EIO");
    return answer;
  }

  async #handle(type: number, body: Writer): Promise<Uint8Array> {
    return (await this.#need(SAY.handle, type, body)).bytes().slice();
  }

  async realPath(path: string): Promise<string> {
    const body = await this.#need(SAY.name, ASK.realpath, new Writer().text(path));
    body.u32();
    return named.decode(body.bytes());
  }

  /** Null: there is none. `follow`: what a link leads to. */
  async stat(path: string, follow = false): Promise<SftpFacts | null> {
    try {
      const type = follow ? ASK.stat : ASK.lstat;
      return (await this.#need(SAY.attrs, type, new Writer().text(path))).facts();
    } catch (error) {
      if (error instanceof YoreError && error.code === "ENOENT") return null;
      throw error;
    }
  }

  async list(path: string): Promise<(SftpFacts & { readonly name: string })[]> {
    const handle = await this.#handle(ASK.opendir, new Writer().text(path));
    const all: (SftpFacts & { name: string })[] = [];
    let heard = 0;
    try {
      for (;;) {
        const body = await this.#get(SAY.name, ASK.readdir, new Writer().bytes(handle));
        const count = body?.u32() ?? 0;
        // (One that names nothing more has come to its end, too.)
        if (!body || !count) return all;
        heard += count;
        if (heard > MOST_LISTED)
          throw new YoreError("This folder has too many files to show", "EOVERFLOW");
        for (let left = count; left > 0; left--) {
          const bytes = body.bytes();
          body.bytes();
          const facts = body.facts();
          let name: string;
          try {
            name = named.decode(bytes);
          } catch {
            continue;
          }
          if (name !== "." && name !== "..") all.push({ ...facts, name });
        }
      }
    } finally {
      this.#need(SAY.status, ASK.close, new Writer().bytes(handle)).catch(() => {});
    }
  }

  async open(
    path: string,
    ways: { readonly read: boolean; readonly write: boolean; readonly create?: "new" | "any" },
  ): Promise<RemoteFile> {
    const flags =
      (ways.read ? OPEN.read : 0) |
      (ways.write ? OPEN.write : 0) |
      (ways.create ? OPEN.create : 0) |
      (ways.create === "new" ? OPEN.exclusive : 0);
    const handle = await this.#handle(ASK.open, new Writer().text(path).u32(flags).u32(0));
    const about = () => new Writer().bytes(handle);
    const facts = await this.stat(path, true).catch((error: unknown) => {
      this.#need(SAY.status, ASK.close, about()).catch(() => {});
      throw error;
    });
    const readPart = async (at: number, count: number): Promise<Uint8Array> => {
      const body = await this.#get(SAY.data, ASK.read, about().u64(at).u32(count));
      const data = body?.bytes() ?? new Uint8Array(0);
      if (data.length > count)
        throw new YoreError("The server sent an answer that Yore can’t read", "EIO");
      return data;
    };
    return {
      size: facts?.size ?? 0,
      modifiedAt: facts?.modifiedAt ?? 0,
      read: async (at, count) => {
        const parts: Promise<Uint8Array>[] = [];
        for (let from = 0; from < count; from += PART)
          parts.push(readPart(at + from, Math.min(PART, count - from)));
        const whole: Uint8Array[] = [];
        for (const [i, part] of (await Promise.all(parts)).entries()) {
          whole.push(part);
          const wanted = Math.min(PART, count - i * PART);
          if (part.length === wanted) continue;
          // Short, and not at the end: the rest is asked for again.
          if (part.length) {
            const done = i * PART + part.length;
            whole.push(await this.#readRest(readPart, at + done, count - done));
          }
          break;
        }
        return Buffer.concat(whole);
      },
      write: async (at, bytes) => {
        const parts: Promise<unknown>[] = [];
        for (let from = 0; from < bytes.length; from += PART)
          parts.push(
            this.#need(
              SAY.status,
              ASK.write,
              about()
                .u64(at + from)
                .bytes(bytes.subarray(from, from + PART)),
            ),
          );
        await Promise.all(parts);
      },
      resize: async (length) => {
        await this.#need(SAY.status, ASK.fsetstat, about().u32(HAS.size).u64(length));
      },
      setModified: async (at) => {
        const seconds = Math.floor(at / 1000);
        await this.#need(
          SAY.status,
          ASK.fsetstat,
          about().u32(HAS.times).u32(seconds).u32(seconds),
        );
      },
      flush: async () => {
        if (!this.#can.has("fsync@openssh.com 1")) return;
        await this.#extended("fsync@openssh.com", (body) => body.bytes(handle));
      },
      close: async () => {
        await this.#need(SAY.status, ASK.close, about());
      },
    };
  }

  async #readRest(
    readPart: (at: number, count: number) => Promise<Uint8Array>,
    at: number,
    count: number,
  ): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for (let done = 0; done < count; ) {
      const part = await readPart(at + done, Math.min(PART, count - done));
      if (!part.length) break;
      parts.push(part);
      done += part.length;
    }
    return Buffer.concat(parts);
  }

  #extended(name: string, more: (body: Writer) => Writer, want = SAY.status): Promise<Reader> {
    return this.#need(want, ASK.extended, more(new Writer().text(name)));
  }

  async setModified(path: string, at: number): Promise<void> {
    const seconds = Math.floor(at / 1000);
    const body = new Writer().text(path).u32(HAS.times).u32(seconds).u32(seconds);
    await this.#need(SAY.status, ASK.setstat, body);
  }
  async makeFolder(path: string): Promise<void> {
    await this.#need(SAY.status, ASK.mkdir, new Writer().text(path).u32(0));
  }
  async removeFolder(path: string): Promise<void> {
    await this.#need(SAY.status, ASK.rmdir, new Writer().text(path));
  }
  async remove(path: string): Promise<void> {
    await this.#need(SAY.status, ASK.remove, new Writer().text(path));
  }
  /** With `replace` what is at `to` goes in the same moment, where the server
   *  can; one that cannot refuses. */
  async rename(from: string, to: string, replace: boolean): Promise<void> {
    if (replace && this.#can.has("posix-rename@openssh.com 1"))
      await this.#extended("posix-rename@openssh.com", (body) => body.text(from).text(to));
    else await this.#need(SAY.status, ASK.rename, new Writer().text(from).text(to));
  }
  async readLink(path: string): Promise<string> {
    const body = await this.#need(SAY.name, ASK.readlink, new Writer().text(path));
    body.u32();
    return named.decode(body.bytes());
  }
  /** Null where the server does not tell. */
  async space(path: string): Promise<{ total: number; free: number } | null> {
    if (!this.#can.has("statvfs@openssh.com 2")) return null;
    const body = await this.#extended("statvfs@openssh.com", (to) => to.text(path), SAY.more);
    body.u64();
    const unit = body.u64();
    const total = body.u64();
    body.u64();
    return { total: total * unit, free: body.u64() * unit };
  }
}
