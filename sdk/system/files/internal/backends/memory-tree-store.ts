// In-memory bindings of the tree-store seams, for headless tests of
// tree-user-fs.ts. Both survive the storage that used them, so a test can
// "kill" a storage mid-operation (a fault hook throws) and open a new one
// over the same bytes and rows, as a restarted worker would.

import {
  metaIndexKey,
  metaKey,
  type ByteTree,
  type MetaPrimaryKey,
  type MetaSchema,
  type MetaStore,
  type MetaStoreName,
  type MetaTx,
  type TreeEntry,
} from "./tree-store.ts";

/** Where a fault hook may stop an operation. */
export type FaultPoint =
  | { readonly kind: "tree"; readonly op: string; readonly path: string }
  | { readonly kind: "meta-commit" };

export interface Faults {
  /** Throw to simulate the process dying just before this point. */
  before?(point: FaultPoint): void;
}

type Node =
  | { kind: "file"; bytes: Uint8Array; modifiedAt: number; version: number }
  | { kind: "directory"; children: Map<string, Node>; modifiedAt: number };

/**
 * A tree file's Blob that dies like an OPFS `File`: reading it (or a slice
 * of it) after its file was rewritten, appended, truncated, moved or removed
 * throws NotReadableError, as Chrome does.
 */
class TreeFileBlob extends Blob {
  readonly #alive: () => boolean;
  constructor(parts: BlobPart[], alive: () => boolean, options?: BlobPropertyBag) {
    super(parts, options);
    this.#alive = alive;
  }
  #check() {
    if (!this.#alive()) {
      const error = new Error("The file changed after this Blob was read");
      error.name = "NotReadableError";
      throw error;
    }
  }
  override arrayBuffer() {
    try {
      this.#check();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return super.arrayBuffer();
  }
  override text() {
    try {
      this.#check();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return super.text();
  }
  override bytes() {
    try {
      this.#check();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return super.bytes();
  }
  override stream() {
    this.#check();
    return super.stream();
  }
  override slice(start?: number, end?: number, type?: string): Blob {
    return new TreeFileBlob([super.slice(start, end)], this.#alive, { type: type ?? "" });
  }
}

function notFound(path: string): Error {
  const error = new Error(`Not found: ${path}`);
  error.name = "NotFoundError";
  return error;
}

function typeMismatch(path: string): Error {
  const error = new Error(`Wrong kind: ${path}`);
  error.name = "TypeMismatchError";
  return error;
}

function split(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

export interface MemoryByteTree extends ByteTree {
  /** Every path in the tree, for assertions. */
  paths(): string[];
  /** Bytes allowed before writes fail with QuotaExceededError. */
  quota: number;
}

export function createMemoryByteTree(
  faults: Faults = {},
  now: () => number = Date.now,
): MemoryByteTree {
  const root: Node = { kind: "directory", children: new Map(), modifiedAt: 0 };
  let clock = 0;
  const stamp = () => Math.max(now(), ++clock);
  const fault = (op: string, path: string) => faults.before?.({ kind: "tree", op, path });

  function lookup(path: string): Node | null {
    let node: Node = root;
    for (const segment of split(path)) {
      if (node.kind !== "directory") return null;
      const next = node.children.get(segment);
      if (!next) return null;
      node = next;
    }
    return node;
  }

  function parentOf(path: string): { dir: Node & { kind: "directory" }; name: string } {
    const segments = split(path);
    const name = segments.pop();
    if (name === undefined) throw new TypeError("The root has no parent");
    const dir = lookup(segments.join("/"));
    if (!dir) throw notFound(segments.join("/"));
    if (dir.kind !== "directory") throw typeMismatch(segments.join("/"));
    return { dir, name };
  }

  function entry(name: string, node: Node): TreeEntry {
    return node.kind === "file"
      ? { name, kind: "file", size: node.bytes.byteLength, modifiedAt: node.modifiedAt }
      : { name, kind: "directory", size: 0, modifiedAt: 0 };
  }

  function used(node: Node = root): number {
    if (node.kind === "file") return node.bytes.byteLength;
    let total = 0;
    for (const child of node.children.values()) total += used(child);
    return total;
  }

  function checkQuota(extra: number) {
    if (used() + extra > tree.quota) {
      const error = new Error("Quota exceeded");
      error.name = "QuotaExceededError";
      throw error;
    }
  }

  const tree: MemoryByteTree = {
    quota: Number.POSITIVE_INFINITY,
    stat(path) {
      const node = lookup(path);
      return Promise.resolve(node ? entry(split(path).at(-1) ?? "", node) : null);
    },
    list(path) {
      const node = lookup(path);
      if (!node) return Promise.reject(notFound(path));
      if (node.kind !== "directory") return Promise.reject(typeMismatch(path));
      return Promise.resolve([...node.children].map(([name, child]) => entry(name, child)));
    },
    read(path) {
      const node = lookup(path);
      if (!node) return Promise.reject(notFound(path));
      if (node.kind !== "file") return Promise.reject(typeMismatch(path));
      const version = node.version;
      const alive = () => lookup(path) === node && node.version === version;
      return Promise.resolve(new TreeFileBlob([node.bytes.slice()], alive));
    },
    mkdir(path) {
      fault("mkdir", path);
      const existing = lookup(path);
      if (existing) {
        return existing.kind === "directory"
          ? Promise.resolve()
          : Promise.reject(typeMismatch(path));
      }
      const { dir, name } = parentOf(path);
      dir.children.set(name, { kind: "directory", children: new Map(), modifiedAt: stamp() });
      return Promise.resolve();
    },
    async write(path, data, options) {
      fault(options?.append ? "append" : "write", path);
      const bytes = new Uint8Array(await data.arrayBuffer());
      const { dir, name } = parentOf(path);
      const prior = dir.children.get(name);
      if (prior?.kind === "directory") throw typeMismatch(path);
      const base = options?.append && prior ? prior.bytes : new Uint8Array(0);
      checkQuota(bytes.byteLength + base.byteLength - (prior?.bytes.byteLength ?? 0));
      const next = new Uint8Array(base.byteLength + bytes.byteLength);
      next.set(base);
      next.set(bytes, base.byteLength);
      if (prior?.kind === "file") prior.version += 1;
      dir.children.set(name, { kind: "file", bytes: next, modifiedAt: stamp(), version: 0 });
    },
    truncate(path, size) {
      fault("truncate", path);
      const node = lookup(path);
      if (!node) return Promise.reject(notFound(path));
      if (node.kind !== "file") return Promise.reject(typeMismatch(path));
      node.bytes = node.bytes.slice(0, size);
      node.modifiedAt = stamp();
      node.version += 1;
      return Promise.resolve();
    },
    move(from, to) {
      fault("move", from);
      const source = parentOf(from);
      const node = source.dir.children.get(source.name);
      if (!node) return Promise.reject(notFound(from));
      if (node.kind !== "file") return Promise.reject(typeMismatch(from));
      const target = parentOf(to);
      if (target.dir.children.get(target.name)?.kind === "directory")
        return Promise.reject(typeMismatch(to));
      const displaced = target.dir.children.get(target.name);
      if (displaced?.kind === "file") displaced.version += 1;
      node.version += 1;
      source.dir.children.delete(source.name);
      target.dir.children.set(target.name, node);
      return Promise.resolve();
    },
    remove(path, options) {
      fault("remove", path);
      const node = lookup(path);
      if (!node) return Promise.resolve();
      if (node.kind === "directory" && node.children.size && !options?.recursive) {
        const error = new Error(`Directory not empty: ${path}`);
        error.name = "InvalidModificationError";
        return Promise.reject(error);
      }
      const { dir, name } = parentOf(path);
      dir.children.delete(name);
      return Promise.resolve();
    },
    paths() {
      const out: string[] = [];
      const walk = (node: Node, prefix: string) => {
        if (node.kind !== "directory") return;
        for (const [name, child] of node.children) {
          const path = prefix ? `${prefix}/${name}` : name;
          out.push(child.kind === "directory" ? `${path}/` : path);
          walk(child, path);
        }
      };
      walk(root, "");
      return out.sort();
    },
  };
  return tree;
}

type Tables = { [S in MetaStoreName]: Map<MetaPrimaryKey, MetaSchema[S]> };

function emptyTables(): Tables {
  return {
    entries: new Map(),
    versions: new Map(),
    sessions: new Map(),
    states: new Map(),
    intents: new Map(),
    counters: new Map(),
  };
}

function sameKey(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, i) => value === b[i]);
  return a === b;
}

export interface MemoryMetaStore extends MetaStore {
  /** Rows of one store, for assertions. */
  rows<S extends MetaStoreName>(store: S): MetaSchema[S][];
  /** Committed transactions so far. */
  readonly commits: number;
}

/** Copy-on-write tables: a transaction that throws leaves nothing behind. */
export function createMemoryMetaStore(faults: Faults = {}): MemoryMetaStore {
  let tables = emptyTables();
  let commits = 0;
  let queue: Promise<unknown> = Promise.resolve();

  function clone(source: Tables): Tables {
    const out = emptyTables();
    for (const store of Object.keys(source) as MetaStoreName[]) {
      const target = out[store] as Map<MetaPrimaryKey, unknown>;
      for (const [key, value] of source[store] as Map<MetaPrimaryKey, unknown>)
        target.set(key, value);
    }
    return out;
  }

  const store: MemoryMetaStore = {
    get commits() {
      return commits;
    },
    rows(name) {
      return [...tables[name].values()].map((row) => structuredClone(row));
    },
    transact<T>(mode: "readonly" | "readwrite", operation: (tx: MetaTx) => Promise<T>) {
      const run = async () => {
        const working = mode === "readwrite" ? clone(tables) : tables;
        let active = true;
        const check = () => {
          if (!active) throw new Error("Metadata transaction is no longer active");
        };
        const table = <S extends MetaStoreName>(name: S) =>
          working[name] as Map<MetaPrimaryKey, MetaSchema[S]>;
        const tx: MetaTx = {
          get(name, key) {
            check();
            const row = table(name).get(key);
            return Promise.resolve(row === undefined ? undefined : structuredClone(row));
          },
          getAll(name) {
            check();
            return Promise.resolve([...table(name).values()].map((row) => structuredClone(row)));
          },
          getAllBy(name, index, key) {
            check();
            return Promise.resolve(
              [...table(name).values()]
                .filter((row) => sameKey(metaIndexKey(name, index, row), key))
                .map((row) => structuredClone(row)),
            );
          },
          put(name, value) {
            check();
            if (mode !== "readwrite") throw new Error("Readonly metadata transaction");
            table(name).set(metaKey(name, value), structuredClone(value));
            return Promise.resolve();
          },
          delete(name, key) {
            check();
            if (mode !== "readwrite") throw new Error("Readonly metadata transaction");
            table(name).delete(key);
            return Promise.resolve();
          },
        };
        try {
          const result = await operation(tx);
          if (mode === "readwrite") {
            faults.before?.({ kind: "meta-commit" });
            tables = working;
            commits += 1;
          }
          return result;
        } finally {
          active = false;
        }
      };
      const result = queue.then(run, run);
      queue = result.catch(() => undefined);
      return result;
    },
    close() {
      return Promise.resolve();
    },
  };
  return store;
}
