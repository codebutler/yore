// scripts/atlas/tiger/node-env.d.ts
// The node: and Bun APIs the TIGER disc build uses, declared for its strict
// typecheck (tsconfig.atlas-tiger.json). The repository has no Node or Bun
// type packages, and the build needs only these few signatures; each mirrors
// its Node declaration, narrowed to what the build calls. Add to it when the
// build starts using another API.

interface ImportMeta {
  /** Bun: the directory of the current module. */
  readonly dir: string;
  /** Bun: whether this module is the entry point. */
  readonly main: boolean;
}

/** Node's Buffer: a Uint8Array with readers and a text decoder. */
interface NodeBuffer extends Uint8Array {
  toString(encoding?: "utf8" | "latin1", start?: number, end?: number): string;
  readUInt16LE(offset: number): number;
  readUInt32LE(offset: number): number;
  readDoubleLE(offset: number): number;
}

declare const Bun: {
  /** Run the garbage collector; `true` waits for a full collection. */
  gc(force: boolean): void;
};

declare const process: {
  readonly env: Record<string, string | undefined>;
  readonly argv: string[];
  memoryUsage(): { rss: number; heapUsed: number };
  /** Microseconds of CPU this process has used. */
  cpuUsage(): { user: number; system: number };
  exit(code?: number): never;
};

declare module "node:fs" {
  export function readFileSync(path: string): NodeBuffer;
  export function readFileSync(path: string, encoding: "utf8" | "latin1"): string;
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  export function appendFileSync(path: string, data: string | Uint8Array): void;
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function renameSync(from: string, to: string): void;
  export function readdirSync(path: string): string[];
  export function statSync(path: string): { size: number };
  export function openSync(path: string, flags: "r" | "w" | "a"): number;
  export function closeSync(fd: number): void;
  export function readSync(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number;
  export function writeSync(fd: number, buffer: Uint8Array): number;
}

declare module "node:path" {
  export function join(...parts: string[]): string;
  export function dirname(path: string): string;
}

declare module "node:zlib" {
  export function gzipSync(data: Uint8Array, options?: { level?: number }): NodeBuffer;
  export function gunzipSync(data: Uint8Array): NodeBuffer;
  export function inflateSync(data: Uint8Array): NodeBuffer;
}

declare module "node:crypto" {
  export function createHash(algorithm: "sha256"): {
    update(data: Uint8Array): void;
    digest(encoding: "hex"): string;
  };
}
