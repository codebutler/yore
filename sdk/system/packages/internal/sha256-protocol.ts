export interface Sha256WorkerRequest {
  readonly blob: Blob;
  readonly sliceBytes?: number;
}

export type Sha256WorkerReply =
  | { readonly type: "progress"; readonly done: number; readonly total: number }
  | { readonly type: "done"; readonly hex: string }
  | { readonly type: "error"; readonly message: string };
