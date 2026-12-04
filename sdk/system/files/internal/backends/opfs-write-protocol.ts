// Messages between the OPFS byte tree (opfs-tree.ts) and its writer worker
// (opfs-write-worker.ts). Paths are segments from the origin's OPFS root.

export type OpfsWriteRequest =
  | { readonly id: number; readonly op: "probe" }
  | {
      readonly id: number;
      readonly op: "write";
      readonly path: readonly string[];
      readonly data: Blob;
      readonly append: boolean;
    }
  | {
      readonly id: number;
      readonly op: "truncate";
      readonly path: readonly string[];
      readonly size: number;
    };

export type OpfsWriteReply =
  | { readonly id: number; readonly ok: true; readonly syncHandles?: boolean }
  | { readonly id: number; readonly ok: false; readonly name: string; readonly message: string };
