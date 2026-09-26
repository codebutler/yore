// Stream — the byte-pipe primitive the whole terminal stack is built on
// (it's the "fd" in §9.1 of docs/terminal.md). A process's stdin/stdout/
// stderr are Streams; a shell pipeline `a | b` is one Stream handed to both
// (a writes, b reads); redirection wraps a VFS read/write in one. The pty's
// slave side reads cooked input from a Stream and writes program output to
// another.
//
// Pure, browser-free, no DOM/timers — imports cleanly headless for `bun test`
// (CLAUDE.md leaf-module rule). It is the fd primitive, so it deliberately
// does NOT know about the VFS, processes, or the tty.
//
// Surface (the §9.1 contract):
//   write(bytes) -> Promise<void>   enqueue bytes; the promise resolves when
//                                   the buffer has drained below the high-water
//                                   mark (backpressure). Throws after end().
//   end()                           signal EOF: no more writes; pending/await
//                                   reads resolve null, iterators finish.
//   onData(cb) -> unsubscribe       push mode: every chunk is broadcast to all
//                                   listeners (fan-out). Late subscribers get
//                                   any buffered-but-undelivered chunks once.
//   onEnd(cb)  -> unsubscribe       fires once when EOF is reached and all
//                                   buffered data has been delivered.
//   read() -> Promise<Uint8Array|null>   pull mode: next chunk, or null at EOF.
//   [Symbol.asyncIterator]()        `for await (const chunk of stream)`.
//   closed                          true once end() has been called.
//
// A Stream is consumed in *one* mode at a time — either push (onData) or pull
// (read/async-iterate). Listeners, when present, take the data; otherwise it
// buffers for the next read()/iteration. Mixing the two on one Stream is not
// supported (and not needed: the pty uses push for the terminal side, pipes
// use pull for the process side).

const EMPTY = new Uint8Array(0);

/** Default backpressure threshold: writers await once this many bytes sit
 * undelivered in the buffer. 64 KiB matches a typical pipe buffer. */
const DEFAULT_HIGH_WATER_MARK = 64 * 1024;

export class Stream {
  /** chunks written but not yet delivered to a consumer */
  private _buffer: Uint8Array[];
  private _bufferedBytes: number;
  private _highWaterMark: number;
  private _ended: boolean;
  /** push-mode data listeners */
  private _dataListeners: Set<(b: Uint8Array) => void>;
  /** end listeners */
  private _endListeners: Set<() => void>;
  /** pending read() resolvers */
  private _readWaiters: Array<(v: Uint8Array | null) => void>;
  /** pending write() backpressure resolvers */
  private _drainWaiters: Array<() => void>;

  /** @param {{ highWaterMark?: number }} [opts] */
  constructor(opts: { highWaterMark?: number } = {}) {
    this._buffer = [];
    this._bufferedBytes = 0;
    this._highWaterMark = opts.highWaterMark ?? DEFAULT_HIGH_WATER_MARK;
    this._ended = false;

    this._dataListeners = new Set();
    this._endListeners = new Set();
    this._readWaiters = [];
    this._drainWaiters = [];
  }

  /** True once end() has been called — no further writes are accepted. */
  get closed() {
    return this._ended;
  }

  /** Bytes currently buffered and undelivered. */
  get bufferedBytes() {
    return this._bufferedBytes;
  }

  /**
   * Write a chunk. Returns a promise that resolves when the buffer is below
   * the high-water mark (immediately if the chunk was delivered straight to a
   * waiting reader / listener). Throws if the stream has ended.
   * @param {Uint8Array} bytes
   * @returns {Promise<void>}
   */
  write(bytes: Uint8Array): Promise<void> {
    if (this._ended) throw new Error("write after end()");
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError("Stream.write expects a Uint8Array");
    }
    if (bytes.length === 0) return Promise.resolve();

    // A reader is already waiting (pull mode) — hand it straight over.
    if (this._readWaiters.length > 0) {
      const resolve = this._readWaiters.shift()!;
      resolve(bytes);
      return Promise.resolve();
    }
    // Push-mode listeners present — broadcast (fan-out) and don't buffer.
    if (this._dataListeners.size > 0) {
      this._broadcast(bytes);
      return Promise.resolve();
    }
    // No consumer ready — buffer and (maybe) apply backpressure.
    this._buffer.push(bytes);
    this._bufferedBytes += bytes.length;
    if (this._bufferedBytes < this._highWaterMark) return Promise.resolve();
    return new Promise((resolve) => this._drainWaiters.push(resolve));
  }

  /** Signal EOF. Idempotent. */
  end() {
    if (this._ended) return;
    this._ended = true;
    // Wake every pending reader with EOF.
    while (this._readWaiters.length > 0) {
      this._readWaiters.shift()!(null);
    }
    // Unblock any backpressured writers (nothing more will drain otherwise).
    while (this._drainWaiters.length > 0) this._drainWaiters.shift()!();
    // If nothing is buffered, EOF is fully reached now.
    if (this._buffer.length === 0) this._fireEnd();
  }

  /**
   * Register a push-mode data listener. Flushes any buffered chunks to it
   * immediately (the first listener drains the buffer). Returns an
   * unsubscribe function.
   * @param {(b: Uint8Array) => void} cb
   * @returns {() => void}
   */
  onData(cb: (b: Uint8Array) => void): () => void {
    this._dataListeners.add(cb);
    if (this._buffer.length > 0) {
      const pending = this._buffer;
      this._buffer = [];
      this._bufferedBytes = 0;
      for (const chunk of pending) cb(chunk);
      this._drainAll();
      if (this._ended) this._fireEnd();
    }
    return () => this._dataListeners.delete(cb);
  }

  /**
   * Register a one-shot EOF listener. Fires immediately if EOF is already
   * fully reached. Returns an unsubscribe function.
   * @param {() => void} cb
   * @returns {() => void}
   */
  onEnd(cb: () => void): () => void {
    if (this._ended && this._buffer.length === 0) {
      cb();
      return () => {};
    }
    this._endListeners.add(cb);
    return () => this._endListeners.delete(cb);
  }

  /**
   * Pull the next chunk, or null at EOF.
   * @returns {Promise<Uint8Array|null>}
   */
  read(): Promise<Uint8Array | null> {
    if (this._buffer.length > 0) {
      const chunk = this._buffer.shift()!;
      this._bufferedBytes -= chunk.length;
      this._drainAll();
      if (this._ended && this._buffer.length === 0) this._fireEnd();
      return Promise.resolve(chunk);
    }
    if (this._ended) return Promise.resolve(null);
    return new Promise((resolve) => this._readWaiters.push(resolve));
  }

  /** @returns {AsyncIterator<Uint8Array>} */
  [Symbol.asyncIterator]() {
    return {
      next: async () => {
        const chunk = await this.read();
        return chunk === null ? { value: undefined, done: true } : { value: chunk, done: false };
      },
    };
  }

  /**
   * Drain the entire stream to a single Uint8Array (await EOF). Handy for
   * command substitution `$(…)` and tests.
   * @returns {Promise<Uint8Array>}
   */
  async readAll(): Promise<Uint8Array> {
    const chunks = [];
    let total = 0;
    for (let c = await this.read(); c !== null; c = await this.read()) {
      chunks.push(c);
      total += c.length;
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return total === 0 ? EMPTY : out;
  }

  _broadcast(bytes: Uint8Array<ArrayBufferLike>) {
    for (const cb of this._dataListeners) cb(bytes);
  }

  _drainAll() {
    if (this._bufferedBytes >= this._highWaterMark) return;
    while (this._drainWaiters.length > 0) this._drainWaiters.shift()!();
  }

  _fireEnd() {
    if (this._endListeners.size === 0) return;
    const listeners = [...this._endListeners];
    this._endListeners.clear();
    for (const cb of listeners) cb();
  }
}

/** Convenience factory. */
export function createStream(opts: { highWaterMark?: number }) {
  return new Stream(opts);
}
