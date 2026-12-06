// The messages between Champagne's page side (session.ts) and its two
// workers: the engine worker, which runs the vendored launcher until the
// guest exits (engine-worker.ts), and the painter worker, which draws the
// guest's windows into their canvases (painter-worker.ts). The launcher's own
// messages (HostMessage) and window updates (WindowInfo) are the fork's
// types, from vendor/champagne/*.d.mts.

import type { HostMessage, OverlayChange } from "../../vendor/champagne/champagne-browser.mjs";
import type { WindowInfo } from "../../vendor/champagne/display-painter.mjs";

export type { HostMessage, OverlayChange, WindowInfo };

/** volume-host.mjs's channel, as the launcher takes it (its `volumes`). */
export interface VolumeChannelConfig {
  readonly names: string[];
  readonly port: MessagePort;
  readonly buffer: SharedArrayBuffer;
}

/** Page → engine worker, once: everything the launcher needs before main. */
export interface EngineBoot {
  readonly type: "boot";
  /** The root piece image's URL. */
  readonly root: string;
  /** The origin-private directory its pieces are kept in. */
  readonly rootCache: string;
  /** Pieces to fetch before the guest starts; null: every piece. */
  readonly prefetch?: readonly number[] | null;
  /** Fetch them and stop (Make Available Offline). */
  readonly prefetchOnly?: boolean;
  /** A first-launch overlay bundle (the warm font and LaunchServices caches). */
  readonly seed: string | null;
  /** The overlay as last saved (applied in order). */
  readonly overlay: readonly OverlayChange[];
  readonly arguments: readonly string[];
  /** Environment for the launcher (CHAMPAGNE_LOG for debugging). */
  readonly env: Record<string, string>;
  /** Where window updates go: the painter worker's end of a channel. */
  readonly port: MessagePort | null;
  /** The input ring's buffer. */
  readonly input: SharedArrayBuffer | null;
  /** The disks the page serves (/Volumes/<name>): volume-host.mjs's channel. */
  readonly volumes: VolumeChannelConfig | null;
  readonly width: number;
  readonly height: number;
}

/** Engine worker → page: the launcher's messages, as it posts them. */
export type EngineMessage = HostMessage;

/** Page → painter worker. The canvas of `attach` rides the platform's
 *  canvas transfer bridge (postCanvasToWorker), as field `canvas`. */
export type PainterInbound =
  | { readonly type: "port"; readonly port: MessagePort }
  | { readonly type: "attach"; readonly id: number; readonly displayPaced: boolean }
  | { readonly type: "detach"; readonly id: number };

/** Painter worker → page. */
export type PainterOutbound =
  | { readonly type: "window"; readonly info: WindowInfo }
  | { readonly type: "close"; readonly id: number }
  /** A frame reached the window's canvas: commit it. */
  | {
      readonly type: "frame";
      readonly id: number;
      readonly width: number;
      readonly height: number;
    };
