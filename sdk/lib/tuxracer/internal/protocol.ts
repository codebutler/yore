import type {
  TuxracerAudioReply,
  TuxracerAudioRequest,
} from "../../../platform/vendors/tuxracer-worker-host.ts";

/** Owned module-worker wire shared by the session and its worker. */
export interface TuxracerBoot {
  readonly type: "boot";
  readonly base: string;
  readonly canvas: unknown;
  readonly hud: unknown;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly displayPaced?: boolean;
  readonly debug?: boolean;
}
export type TuxracerRequest =
  | TuxracerBoot
  | { readonly type: "input"; readonly ev: "mouse" | "key"; readonly kind: string }
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  | { readonly type: "audio"; readonly reply: TuxracerAudioReply }
  | { readonly type: "quit" };
export type TuxracerReply =
  | { readonly type: "log" | "fatal"; readonly text: string }
  | { readonly type: "audio"; readonly request: TuxracerAudioRequest }
  | { readonly type: "frame"; readonly layer: "game" | "hud" }
  | { readonly type: "painted" | "ready" | "quit-done" };
