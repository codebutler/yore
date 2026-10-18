// Semantic host-folder grants and path operations. Browser picker handles,
// permissions, and persisted grants belong to the selected platform host.

declare const hostDirectoryBrand: unique symbol;

/** An opaque, platform-owned grant for one host directory. */
export type HostDirectoryGrant = {
  readonly [hostDirectoryBrand]: true;
};

export type HostDirectoryNode =
  | { kind: "directory"; name: string }
  | {
      kind: "file";
      name: string;
      mime: string;
      size?: number;
      modifiedAt?: number;
    };

export class HostDirectoryError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "HostDirectoryError";
    this.code = code;
  }
}

export interface HostDirectoryOperations {
  list(grant: HostDirectoryGrant, path: string): Promise<HostDirectoryNode[]>;
  stat(grant: HostDirectoryGrant, path: string): Promise<HostDirectoryNode | null>;
  readBlob(grant: HostDirectoryGrant, path: string): Promise<Blob>;
  write(grant: HostDirectoryGrant, path: string, content: Blob): Promise<void>;
  mkdir(grant: HostDirectoryGrant, path: string): Promise<void>;
  patch(grant: HostDirectoryGrant, path: string, content: Blob): Promise<void>;
  remove(grant: HostDirectoryGrant, path: string): Promise<void>;
  move(grant: HostDirectoryGrant, source: string, destination: string): Promise<void>;
}

export interface HostDirectoryHost {
  readonly operations: HostDirectoryOperations;
  canPickHostDirectory(): boolean;
  pickHostDirectory(): Promise<HostDirectoryGrant | null>;
  hostDirectoryName(grant: HostDirectoryGrant): string;
  hostDirectoryKey(grant: HostDirectoryGrant): string;
  sameHostDirectory(first: HostDirectoryGrant, second: HostDirectoryGrant): Promise<boolean>;
  rememberHostDirectory(grant: HostDirectoryGrant): Promise<void>;
  rememberedHostDirectories(): Promise<HostDirectoryGrant[]>;
  forgetHostDirectory(grant: HostDirectoryGrant): Promise<void>;
}

let current: HostDirectoryHost | null = null;

export function bindHostDirectoryHost(host: HostDirectoryHost): () => void {
  if (current) throw new Error("Host directory host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

function selected(): HostDirectoryHost {
  if (!current)
    throw new HostDirectoryError("Host folders are unavailable on this host", "ENOTSUP");
  return current;
}

/** Stable path API used by the VFS backend, regardless of the active host. */
export const hostDirectoryOperations: HostDirectoryOperations = {
  async list(grant, path) {
    return selected().operations.list(grant, path);
  },
  async stat(grant, path) {
    return selected().operations.stat(grant, path);
  },
  async readBlob(grant, path) {
    return selected().operations.readBlob(grant, path);
  },
  async write(grant, path, content) {
    return selected().operations.write(grant, path, content);
  },
  async mkdir(grant, path) {
    return selected().operations.mkdir(grant, path);
  },
  async patch(grant, path, content) {
    return selected().operations.patch(grant, path, content);
  },
  async remove(grant, path) {
    return selected().operations.remove(grant, path);
  },
  async move(grant, source, destination) {
    return selected().operations.move(grant, source, destination);
  },
};

export function canPickHostDirectory(): boolean {
  return current?.canPickHostDirectory() ?? false;
}

export function pickHostDirectory(): Promise<HostDirectoryGrant | null> {
  if (!current)
    return Promise.reject(
      new HostDirectoryError("Host folders are unavailable on this host", "ENOTSUP"),
    );
  return current.pickHostDirectory();
}

export function hostDirectoryName(grant: HostDirectoryGrant): string {
  return selected().hostDirectoryName(grant);
}

export function hostDirectoryKey(grant: HostDirectoryGrant): string {
  return selected().hostDirectoryKey(grant);
}

export async function sameHostDirectory(
  first: HostDirectoryGrant,
  second: HostDirectoryGrant,
): Promise<boolean> {
  return selected().sameHostDirectory(first, second);
}

export function rememberHostDirectory(grant: HostDirectoryGrant): Promise<void> {
  return selected().rememberHostDirectory(grant);
}

export function rememberedHostDirectories(): Promise<HostDirectoryGrant[]> {
  return current?.rememberedHostDirectories() ?? Promise.resolve([]);
}

export async function forgetHostDirectory(grant: HostDirectoryGrant): Promise<void> {
  return selected().forgetHostDirectory(grant);
}
