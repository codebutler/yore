// Value-only retained contract for an injected browser/engine canvas.

export type EngineSurfaceId = string & { readonly __engineSurfaceId: unique symbol };

export type EngineSurfaceLocation =
  | {
      readonly kind: "yore";
      readonly url: string;
      readonly hostname: string;
      readonly path: string;
      readonly pubkey: string;
    }
  | { readonly kind: "file"; readonly url: string; readonly path: string }
  | { readonly kind: "http"; readonly url: string }
  | { readonly kind: "unknown"; readonly url: string };

export type EngineSurfaceLocationChange = "same" | "redirect" | "navigate" | "seed";

export interface EngineSurfaceState {
  readonly registration: EngineSurfaceId;
  readonly parked: boolean;
}

export interface EngineSurfaceLoad {
  readonly url: string;
  readonly pubkey?: string | null;
  readonly zone?: string;
}

export type EngineSurfaceAction =
  | { readonly type: "load"; readonly options: EngineSurfaceLoad }
  | { readonly type: "reload" }
  | { readonly type: "back" }
  | { readonly type: "forward" };
