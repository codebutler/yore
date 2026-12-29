/** A whole Blob, or the content a piece at a time: the next one goes when the
 *  worker says so, and null after the last. */
export type Sha256WorkerRequest =
  | { readonly blob: Blob; readonly sliceBytes?: number }
  | { readonly piece: Uint8Array | null };

export type Sha256WorkerReply =
  | { readonly type: "next" }
  | { readonly type: "progress"; readonly done: number; readonly total: number }
  | { readonly type: "done"; readonly hex: string }
  | { readonly type: "error"; readonly message: string };
