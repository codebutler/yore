/** Messages exchanged by the native graph worker and its sole task owner. */
export type AudioGraphOperation =
  | {
      readonly operation: "open";
      readonly module: string;
      readonly options: unknown;
      readonly repository: string;
    }
  | { readonly operation: "call"; readonly method: string; readonly args: unknown[] }
  | { readonly operation: "render" }
  | { readonly operation: "close" };

export type AudioGraphRequest =
  | (AudioGraphOperation & { readonly id: number })
  | { readonly operation: "cancel" };

export interface AudioGraphResponse {
  readonly id: number;
  readonly result?: unknown;
  readonly error?: Error;
}
