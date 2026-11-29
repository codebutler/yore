/** Structural native FS contract shared by Emscripten worker hosts and VFS mounts. */
export interface EmscriptenFsNode {
  id?: number;
  name: string;
  mode: number;
  parent: EmscriptenFsNode | null;
  node_ops?: unknown;
  stream_ops?: unknown;
  vfsRel?: string;
  [k: string]: unknown;
}

export interface EmscriptenFs {
  createNode(
    parent: EmscriptenFsNode | null,
    name: string,
    mode: number,
    dev: number,
  ): EmscriptenFsNode;
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
  ErrnoError: new (errno: number) => Error;
}
