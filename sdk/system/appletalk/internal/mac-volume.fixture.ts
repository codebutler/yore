// A test volume host that behaves like a Mac's own file server, not like
// Yore's drop box (./volumes.ts): any file may be replaced, renamed, moved
// or deleted, folders made, forks and Finder info kept. It answers the
// engine's volume calls (Embed/README.md) from an in-memory tree, so the
// AFP CLIENT (./neighbors-source.ts) is tested end to end against the
// engine's real server. Test-only.

import { AFP, OP, RecordReader, RecordWriter, type AtRecord, encodeRecord } from "./records.ts";

export interface MacNode {
  id: number;
  parent: number;
  name: string;
  dir: boolean;
  data: Uint8Array<ArrayBuffer>;
  rsrc: Uint8Array<ArrayBuffer>;
  finderInfo: Uint8Array<ArrayBuffer>;
  attributes: number;
  created: number;
  modified: number;
}

export interface MacVolumeSpec {
  readonly id: number;
  readonly name: string;
  /** Path ("Folder/Name") → contents ("" a folder), plus optional codes. */
  readonly files: Record<
    string,
    | string
    | Uint8Array
    | { data?: Uint8Array | string; rsrc?: Uint8Array; type?: string; creator?: string }
  >;
}

/** AFP date (seconds since 2000) of a Unix ms. */
const afpDate = (ms: number) => Math.floor(ms / 1000) - 946_684_800;

export class MacVolumeHost {
  readonly volumes = new Map<number, Map<number, MacNode>>();
  readonly calls: string[] = [];
  #nextId = 100;
  readonly #forks = new Map<number, { vol: number; node: MacNode; rsrc: boolean }>();
  #nextFork = 1;
  /** Optional: what a call answers instead (a hostile server). */
  override: ((call: AtRecord) => Uint8Array | null) | null = null;

  constructor(specs: readonly MacVolumeSpec[]) {
    const now = afpDate(Date.now());
    for (const spec of specs) {
      const nodes = new Map<number, MacNode>();
      nodes.set(2, {
        id: 2,
        parent: 1,
        name: spec.name,
        dir: true,
        data: new Uint8Array(0),
        rsrc: new Uint8Array(0),
        finderInfo: new Uint8Array(32),
        attributes: 0,
        created: now,
        modified: now,
      });
      this.volumes.set(spec.id, nodes);
      for (const [path, value] of Object.entries(spec.files)) {
        const parts = path.split("/");
        let parent = 2;
        for (let i = 0; i < parts.length; i++) {
          const last = i === parts.length - 1;
          const name = parts[i];
          if (name === undefined) continue;
          const existing = [...nodes.values()].find((n) => n.parent === parent && n.name === name);
          if (existing) {
            parent = existing.id;
            continue;
          }
          const isDir = !last || value === "";
          const node: MacNode = {
            id: this.#nextId++,
            parent,
            name,
            dir: isDir,
            data: new Uint8Array(0),
            rsrc: new Uint8Array(0),
            finderInfo: new Uint8Array(32),
            attributes: 0,
            created: now,
            modified: now,
          };
          if (last && !isDir) {
            const v = value;
            const asBytes = (x: string | Uint8Array) =>
              typeof x === "string" ? new TextEncoder().encode(x) : new Uint8Array(x);
            if (typeof v === "string" || v instanceof Uint8Array) node.data = asBytes(v);
            else {
              node.data = asBytes(v.data ?? "");
              node.rsrc = new Uint8Array(v.rsrc ?? new Uint8Array(0));
              const put = (at: number, code?: string) => {
                if (code) for (let k = 0; k < 4; k++) node.finderInfo[at + k] = code.charCodeAt(k);
              };
              put(0, v.type);
              put(4, v.creator);
            }
          }
          nodes.set(node.id, node);
          parent = node.id;
        }
      }
    }
  }

  /** A node by volume and slash path ("" the root). */
  find(vol: number, path: string): MacNode | null {
    const nodes = this.volumes.get(vol);
    const root = nodes?.get(2);
    if (!nodes || !root) return null;
    let at: MacNode = root;
    for (const part of path.split("/").filter(Boolean)) {
      const parentId = at.id;
      const next = [...nodes.values()].find((n) => n.parent === parentId && n.name === part);
      if (!next) return null;
      at = next;
    }
    return at;
  }

  #child(vol: number, dir: number, name: string): MacNode | null {
    const nodes = this.volumes.get(vol);
    if (!nodes) return null;
    if (name === "") return nodes.get(dir) ?? null;
    return (
      [...nodes.values()].find(
        (n) => n.parent === dir && n.name.toLowerCase() === name.toLowerCase(),
      ) ?? null
    );
  }

  #info(w: RecordWriter, vol: number, n: MacNode): void {
    const nodes = this.volumes.get(vol);
    w.u32(n.id)
      .u32(n.parent)
      .u8(n.dir ? 1 : 0)
      .u16(n.attributes)
      .u32(n.created >>> 0)
      .u32(n.modified >>> 0)
      .bytes(n.finderInfo)
      .u64(n.data.length)
      .u64(n.rsrc.length)
      .u16(n.dir && nodes ? [...nodes.values()].filter((c) => c.parent === n.id).length : 0)
      .str(n.name);
  }

  /** Answers one volume call: the reply record. */
  handle(call: AtRecord): Promise<Uint8Array> {
    return Promise.resolve(this.#handleSync(call));
  }

  #handleSync(call: AtRecord): Uint8Array {
    const reply = (status: number, payload: Uint8Array = new Uint8Array(0)) =>
      encodeRecord({ id: call.id, op: call.op, status, payload });
    const forced = this.override?.(call);
    if (forced) return forced;
    const r = new RecordReader(call.payload);
    const w = new RecordWriter();
    try {
      switch (call.op) {
        case OP.volumeInfo: {
          r.u16();
          const now = afpDate(Date.now());
          w.u16(0)
            .u32(now)
            .u32(now)
            .u64(64 * 1024 * 1024)
            .u64(128 * 1024 * 1024)
            .u32(512);
          return reply(0, w.done());
        }
        case OP.volumeEnumerate: {
          const vol = r.u16();
          const dir = r.u32();
          const at = this.#child(vol, dir, r.str());
          const nodes = this.volumes.get(vol);
          if (!at?.dir || !nodes) return reply(AFP.objectNotFound);
          const kids = [...nodes.values()].filter((n) => n.parent === at.id);
          w.u16(kids.length);
          for (const k of kids) this.#info(w, vol, k);
          return reply(0, w.done());
        }
        case OP.volumeGetInfo: {
          const vol = r.u16();
          const dir = r.u32();
          const name = r.str();
          this.calls.push(`getInfo ${name}`);
          const at = this.#child(vol, dir, name);
          if (!at) return reply(AFP.objectNotFound);
          this.#info(w, vol, at);
          return reply(0, w.done());
        }
        case OP.volumeCreateFile:
        case OP.volumeCreateDirectory: {
          const vol = r.u16();
          const dir = r.u32();
          const name = r.str();
          if (this.#child(vol, dir, name)) return reply(AFP.objectExists);
          const now = afpDate(Date.now());
          const node: MacNode = {
            id: this.#nextId++,
            parent: dir,
            name,
            dir: call.op === OP.volumeCreateDirectory,
            data: new Uint8Array(0),
            rsrc: new Uint8Array(0),
            finderInfo: new Uint8Array(32),
            attributes: 0,
            created: now,
            modified: now,
          };
          const nodes = this.volumes.get(vol);
          if (!nodes) return reply(AFP.objectNotFound);
          nodes.set(node.id, node);
          this.calls.push(`create ${name}`);
          return call.op === OP.volumeCreateDirectory ? reply(0, w.u32(node.id).done()) : reply(0);
        }
        case OP.volumeDelete: {
          const vol = r.u16();
          const at = this.#child(vol, r.u32(), r.str());
          const nodes = this.volumes.get(vol);
          if (!at || !nodes) return reply(AFP.objectNotFound);
          if (at.dir && [...nodes.values()].some((n) => n.parent === at.id))
            return reply(AFP.dirNotEmpty);
          nodes.delete(at.id);
          this.calls.push(`delete ${at.name}`);
          return reply(0);
        }
        case OP.volumeRename: {
          const vol = r.u16();
          const dir = r.u32();
          const at = this.#child(vol, dir, r.str());
          const to = r.str();
          if (!at) return reply(AFP.objectNotFound);
          const other = this.#child(vol, dir, to);
          if (other && other !== at) return reply(AFP.objectExists);
          this.calls.push(`rename ${at.name} ${to}`);
          at.name = to;
          return reply(0);
        }
        case OP.volumeMove: {
          const vol = r.u16();
          const at = this.#child(vol, r.u32(), r.str());
          const dst = r.u32();
          const to = r.str();
          if (!at) return reply(AFP.objectNotFound);
          at.parent = dst;
          if (to) at.name = to;
          return reply(0);
        }
        case OP.forkOpen: {
          const vol = r.u16();
          const at = this.#child(vol, r.u32(), r.str());
          const rsrc = r.u8() === 1;
          if (!at || at.dir) return reply(AFP.objectNotFound);
          const handle = this.#nextFork++;
          this.#forks.set(handle, { vol, node: at, rsrc });
          return reply(0, w.u32(handle).done());
        }
        case OP.forkRead: {
          const f = this.#forks.get(r.u32());
          if (!f) return reply(AFP.paramErr);
          const offset = r.u64();
          const length = r.u32();
          const bytes = f.rsrc ? f.node.rsrc : f.node.data;
          return reply(0, bytes.slice(offset, offset + length));
        }
        case OP.forkWrite: {
          const f = this.#forks.get(r.u32());
          if (!f) return reply(AFP.paramErr);
          const offset = r.u64();
          const data = r.rest();
          const old = f.rsrc ? f.node.rsrc : f.node.data;
          const next = new Uint8Array(Math.max(old.length, offset + data.length));
          next.set(old);
          next.set(data, offset);
          if (f.rsrc) f.node.rsrc = next;
          else f.node.data = next;
          return reply(0, w.u64(offset + data.length).done());
        }
        case OP.forkGetLength: {
          const f = this.#forks.get(r.u32());
          if (!f) return reply(AFP.paramErr);
          return reply(0, w.u64((f.rsrc ? f.node.rsrc : f.node.data).length).done());
        }
        case OP.forkSetLength: {
          const f = this.#forks.get(r.u32());
          if (!f) return reply(AFP.paramErr);
          const length = r.u64();
          const old = f.rsrc ? f.node.rsrc : f.node.data;
          const next = new Uint8Array(length);
          next.set(old.subarray(0, length));
          if (f.rsrc) f.node.rsrc = next;
          else f.node.data = next;
          return reply(0);
        }
        case OP.forkClose:
          this.#forks.delete(r.u32());
          return reply(0);
        case OP.volumeSetInfo: {
          const vol = r.u16();
          const at = this.#child(vol, r.u32(), r.str());
          const bitmap = r.u16();
          r.u16();
          const created = r.u32();
          r.u32();
          const info = r.bytes(32);
          if (!at) return reply(AFP.objectNotFound);
          if (bitmap & (1 << 2)) at.created = created;
          if (bitmap & (1 << 5)) at.finderInfo = info.slice();
          return reply(0);
        }
        default:
          return reply(-2);
      }
    } catch {
      return reply(AFP.paramErr);
    }
  }
}

/** serverStart's payload with every option (Embed/README.md). */
export function serverStartPayload(opts: {
  name: string;
  volumes: readonly { id: number; name: string; readOnly?: boolean; password?: string }[];
  guests: boolean;
  users: readonly { name: string; password: string }[];
}): Uint8Array {
  const w = new RecordWriter().str(opts.name).u16(opts.volumes.length);
  // bit 2: the host can move (so FPMoveAndRename reaches volumeMove).
  for (const v of opts.volumes)
    w.u16(v.id)
      .u8((v.readOnly ? 1 : 0) | 4)
      .str(v.name);
  w.u16(opts.guests ? 1 : 0).u16(opts.users.length);
  for (const u of opts.users) {
    const pw = new TextEncoder().encode(u.password);
    w.str(u.name).u8(pw.length).bytes(pw);
  }
  w.u16(opts.volumes.length);
  for (const v of opts.volumes) {
    const pw = new TextEncoder().encode(v.password ?? "");
    w.u16(v.id).u8(0).u8(pw.length).bytes(pw);
  }
  return w.done();
}
