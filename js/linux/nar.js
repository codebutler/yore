// nar.js — the Nix Archive (NAR) format: encode/decode (#74, docs/linux.md §3,
// Phase E/N2). NAR is Nix's canonical, reproducible serialization of a file
// tree — the payload a binary cache ships for every store path. The substituter
// (nix-substitute.js) fetches a `.nar`, decodes it here, hashes the bytes
// (nix-base32) to verify integrity, and lays the tree into the /nix store.
//
// Format (Nix `libutil/archive.cc`), all integers little-endian u64, every
// string length-prefixed and zero-padded to an 8-byte boundary:
//
//   nar      = str "nix-archive-1" node
//   node     = str "(" str "type" (
//                str "regular"   [str "executable" str ""] str "contents" str <bytes>
//              | str "symlink"   str "target" str <path>
//              | str "directory" ( str "entry" str "(" str "name" str <name>
//                                  str "node" node str ")" )*
//              ) str ")"
//   directory entries are emitted sorted by name (byte order) — that ordering
//   is what makes the NAR (and thus its hash) reproducible.
//
// Node shape (decoded / accepted by encode):
//   { type:'regular',   executable?:boolean, contents:Uint8Array }
//   { type:'symlink',   target:string }
//   { type:'directory', entries:{ [name]:node } }
//
// Pure + dependency-light (no crypto, no DOM) so it loads headless under
// `bun test`. Hashing lives in nix-substitute.js (it needs crypto.subtle).

const enc = new TextEncoder();
const dec = new TextDecoder();
const MAGIC = "nix-archive-1";

// ── encode ──────────────────────────────────────────────────────────────────

function pad8(n) {
  return (8 - (n & 7)) & 7;
}

class Sink {
  constructor() {
    /** @type {Uint8Array[]} */ this.chunks = [];
    this.len = 0;
  }
  raw(u8) {
    this.chunks.push(u8);
    this.len += u8.length;
  }
  u64(n) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setUint32(0, n >>> 0, true);
    new DataView(b.buffer).setUint32(4, Math.floor(n / 0x100000000), true);
    this.raw(b);
  }
  // A NAR string: u64 length, the bytes, then NUL padding to an 8-byte multiple.
  str(bytesOrText) {
    const u8 = bytesOrText instanceof Uint8Array ? bytesOrText : enc.encode(String(bytesOrText));
    this.u64(u8.length);
    this.raw(u8);
    const p = pad8(u8.length);
    if (p) this.raw(new Uint8Array(p));
  }
  concat() {
    const out = new Uint8Array(this.len);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}

function encodeNode(sink, node) {
  sink.str("(");
  sink.str("type");
  if (node.type === "regular") {
    sink.str("regular");
    if (node.executable) {
      sink.str("executable");
      sink.str("");
    }
    sink.str("contents");
    sink.str(node.contents || new Uint8Array(0));
  } else if (node.type === "symlink") {
    sink.str("symlink");
    sink.str("target");
    sink.str(node.target || "");
  } else if (node.type === "directory") {
    sink.str("directory");
    for (const name of Object.keys(node.entries || {}).sort()) {
      sink.str("entry");
      sink.str("(");
      sink.str("name");
      sink.str(name);
      sink.str("node");
      encodeNode(sink, node.entries[name]);
      sink.str(")");
    }
  } else {
    throw new Error("encodeNar: unknown node type " + JSON.stringify(node.type));
  }
  sink.str(")");
}

/**
 * Serialize a node tree to a NAR (`Uint8Array`, including the magic header).
 * @param {any} root
 * @returns {Uint8Array}
 */
export function encodeNar(root) {
  const sink = new Sink();
  sink.str(MAGIC);
  encodeNode(sink, root);
  return sink.concat();
}

// ── decode ──────────────────────────────────────────────────────────────────

class Cursor {
  constructor(bytes) {
    this.b = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.p = 0;
  }
  u64() {
    const lo = this.dv.getUint32(this.p, true);
    const hi = this.dv.getUint32(this.p + 4, true);
    this.p += 8;
    return hi * 0x100000000 + lo;
  }
  rawStr() {
    const n = this.u64();
    if (this.p + n > this.b.length) throw new Error("decodeNar: truncated string");
    const out = this.b.subarray(this.p, this.p + n);
    this.p += n + pad8(n);
    return out;
  }
  str() {
    return dec.decode(this.rawStr());
  }
  expect(tok) {
    const got = this.str();
    if (got !== tok)
      throw new Error(`decodeNar: expected ${JSON.stringify(tok)}, got ${JSON.stringify(got)}`);
  }
}

function decodeNode(c) {
  c.expect("(");
  c.expect("type");
  const type = c.str();
  if (type === "regular") {
    const node = { type: "regular", executable: false, contents: new Uint8Array(0) };
    let tag = c.str();
    if (tag === "executable") {
      c.str(); // the empty value
      node.executable = true;
      tag = c.str();
    }
    if (tag === "contents") {
      node.contents = c.rawStr().slice(); // copy out of the backing buffer
      tag = c.str();
    }
    if (tag !== ")")
      throw new Error("decodeNar: bad regular-file terminator " + JSON.stringify(tag));
    return node;
  }
  if (type === "symlink") {
    c.expect("target");
    const node = { type: "symlink", target: c.str() };
    c.expect(")");
    return node;
  }
  if (type === "directory") {
    const entries = {};
    for (;;) {
      const tag = c.str();
      if (tag === ")") break;
      if (tag !== "entry")
        throw new Error("decodeNar: expected 'entry', got " + JSON.stringify(tag));
      c.expect("(");
      c.expect("name");
      const name = c.str();
      c.expect("node");
      entries[name] = decodeNode(c);
      c.expect(")"); // close this entry
    }
    return { type: "directory", entries };
  }
  throw new Error("decodeNar: unknown node type " + JSON.stringify(type));
}

/**
 * Parse a NAR (`Uint8Array`) into a node tree. Inverse of encodeNar.
 * @param {Uint8Array} bytes
 * @returns {any}
 */
export function decodeNar(bytes) {
  const c = new Cursor(bytes);
  c.expect(MAGIC);
  return decodeNode(c);
}

// ── flat file-map convenience (the shape nix-store.js consumes) ──────────────

/**
 * Build a NAR directory node from a flat `{ "bin/prog": bytes }` map.
 * @param {Record<string, Uint8Array>} files
 * @param {(path: string) => boolean} [isExecutable] mark which paths are +x
 * @returns {any} a directory node
 */
export function filesToNode(files, isExecutable = () => false) {
  const root = { type: "directory", entries: {} };
  for (const [path, bytes] of Object.entries(files)) {
    const segs = path.split("/").filter(Boolean);
    let dir = root;
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i];
      if (!dir.entries[seg]) dir.entries[seg] = { type: "directory", entries: {} };
      dir = dir.entries[seg];
    }
    dir.entries[segs[segs.length - 1]] = {
      type: "regular",
      executable: !!isExecutable(path),
      contents: bytes,
    };
  }
  return root;
}

/**
 * Flatten a decoded NAR node tree back to `{ "bin/prog": bytes }`. Regular
 * files only — symlinks and empty directories aren't representable in the flat
 * map the store seeds from (a real-package concern deferred past this spike);
 * a symlink node throws rather than being silently dropped.
 * @param {any} node a directory node (a NAR store path is a directory)
 * @returns {Record<string, Uint8Array>}
 */
export function nodeToFiles(node) {
  /** @type {Record<string, Uint8Array>} */
  const out = {};
  const walk = (n, prefix) => {
    if (n.type === "regular") {
      out[prefix] = n.contents;
    } else if (n.type === "directory") {
      for (const name of Object.keys(n.entries).sort()) {
        walk(n.entries[name], prefix ? prefix + "/" + name : name);
      }
    } else {
      throw new Error("nodeToFiles: symlink nodes aren't supported in this spike (" + prefix + ")");
    }
  };
  walk(node, "");
  return out;
}
