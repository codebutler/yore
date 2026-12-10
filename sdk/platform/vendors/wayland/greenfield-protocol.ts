// The messages between the Wayland compositor's two halves: the Greenfield
// session in its worker (greenfield-session.ts) and the shell on the page's
// thread (compositor.ts), which owns the desktop windows. Plain values only;
// a surface is named by its Greenfield id and client id.

import type { WaylandClipboardData } from "./clipboard.ts";

/** A Greenfield surface, by id: what CompositorSurface carries. */
export interface WaylandSurfaceRef {
  readonly id: number;
  readonly client: string;
}

export interface WaylandSurfaceContent {
  readonly width: number;
  readonly height: number;
  /** Worker callback start on the shared performance timeline, when tracing. */
  readonly contentStartedAt?: number;
  /** RGBA, `width × height`. */
  readonly data?: Uint8ClampedArray;
  /** A child surface (popup, subsurface): its parent and offset from it. */
  readonly parent?: {
    readonly id: number;
    readonly client: string;
    readonly dx: number;
    readonly dy: number;
  };
  /** The visible window rect within the buffer (xdg window geometry). */
  readonly geometry?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

/** A file descriptor crossing between the guest and the compositor: a shm
 *  region (a live view over guest memory, or the bytes of a server→client fd
 *  such as the keymap), or a pipe. From the guest, `{ pipe }` names a guest
 *  pipe the compositor writes into (wl_data_offer.receive); toward the guest,
 *  a host pipe the guest writes into (wl_data_source.send). */
export type WaylandGuestFd = Uint8Array | { readonly pipe: number };

/** A browser GPU producer supplies a transferable fd to web_bitmapbuf_factory. */
export type WaylandInputFd = WaylandGuestFd | ImageBitmap;

export interface WaylandSizeLimits {
  readonly minWidth: number;
  readonly minHeight: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
}

/** Worker → shell. */
export type GreenfieldEvent =
  | { readonly type: "ready" }
  | { readonly type: "failed"; readonly message: string }
  | { readonly type: "notify"; readonly variant: string; readonly message: string }
  /** The pointer the compositor shows (Greenfield sets one for the whole
   *  seat; the shell shows it over the surface the pointer is on). */
  | { readonly type: "cursor"; readonly cursor: GreenfieldCursor }
  /** A trace line from the worker (only when booted with `debug`). */
  | { readonly type: "log"; readonly text: string }
  | { readonly type: "frame-drawn"; readonly surface: WaylandSurfaceRef }
  | { readonly type: "surface-created"; readonly surface: WaylandSurfaceRef }
  | {
      readonly type: "surface-content";
      readonly surface: WaylandSurfaceRef;
      readonly content: WaylandSurfaceContent;
    }
  | { readonly type: "surface-title"; readonly surface: WaylandSurfaceRef; readonly title: string }
  | { readonly type: "surface-app-id"; readonly surface: WaylandSurfaceRef; readonly appId: string }
  | {
      readonly type: "surface-activation";
      readonly surface: WaylandSurfaceRef;
      readonly active: boolean;
    }
  | {
      readonly type: "surface-attention-requested";
      readonly surface: WaylandSurfaceRef;
      readonly requested: boolean;
    }
  | { readonly type: "surface-focus-requested"; readonly surface: WaylandSurfaceRef }
  | {
      readonly type: "surface-decoration-mode";
      readonly surface: WaylandSurfaceRef;
      readonly mode: "client" | "server";
    }
  | { readonly type: "surface-move-requested"; readonly surface: WaylandSurfaceRef }
  | {
      readonly type: "surface-maximize-requested";
      readonly surface: WaylandSurfaceRef;
      readonly maximized: boolean;
    }
  | { readonly type: "surface-minimize-requested"; readonly surface: WaylandSurfaceRef }
  | {
      readonly type: "surface-size-limits";
      readonly surface: WaylandSurfaceRef;
      readonly limits: WaylandSizeLimits;
    }
  | {
      readonly type: "surface-resize-requested";
      readonly surface: WaylandSurfaceRef;
      readonly edges: number;
    }
  | { readonly type: "surface-destroyed"; readonly surface: WaylandSurfaceRef }
  /** Server → guest bytes (and fd payloads) for one client. */
  | {
      readonly type: "push-in";
      readonly clientId: string;
      readonly bytes: Uint8Array;
      readonly fds?: WaylandGuestFd[];
    }
  /** Bytes for a guest pipe (a paste into the guest), then its end. */
  | { readonly type: "guest-pipe-write"; readonly pipe: number; readonly bytes: Uint8Array }
  | { readonly type: "guest-pipe-close"; readonly pipe: number }
  /** Greenfield asks for the desktop's clipboard (answered by
   *  `clipboard-data` with the same id) or replaces it with a guest copy. */
  | { readonly type: "clipboard-read"; readonly id: number }
  | { readonly type: "clipboard-write"; readonly data: WaylandClipboardData };

/** Shell → worker. */
export type GreenfieldCommand =
  | {
      readonly type: "boot";
      /** The site root, for the worker's own loads. */
      readonly root: string;
      readonly outputWidth: number;
      readonly outputHeight: number;
      readonly debug: boolean;
      readonly trace: boolean;
      readonly pixelDebug: boolean;
    }
  | {
      readonly type: "bind-canvas";
      readonly surface: WaylandSurfaceRef;
      readonly canvas: OffscreenCanvas;
      readonly scale: number;
      readonly displayPaced: boolean;
    }
  | { readonly type: "canvas-scale"; readonly surface: WaylandSurfaceRef; readonly scale: number }
  | { readonly type: "frame-due"; readonly surface: WaylandSurfaceRef }
  | { readonly type: "output-size"; readonly width: number; readonly height: number }
  | {
      readonly type: "pointer-motion";
      readonly surface: WaylandSurfaceRef;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "pointer-button";
      readonly surface: WaylandSurfaceRef;
      readonly button: number;
      readonly released: boolean;
    }
  | { readonly type: "pointer-leave"; readonly surface: WaylandSurfaceRef }
  | { readonly type: "key"; readonly code: string; readonly down: boolean }
  | { readonly type: "activate"; readonly surface: WaylandSurfaceRef }
  | { readonly type: "deactivate-all" }
  | {
      readonly type: "configure-size";
      readonly surface: WaylandSurfaceRef;
      readonly width: number;
      readonly height: number;
      readonly resizing?: boolean;
    }
  | { readonly type: "request-close"; readonly surface: WaylandSurfaceRef }
  | { readonly type: "close-client"; readonly clientId: string }
  /** Guest → server wire bytes for one client; `fds` are live shm views. */
  | {
      readonly type: "feed";
      readonly clientId: string;
      readonly buffer: Uint32Array;
      readonly fds: WaylandInputFd[];
    }
  /** What the guest wrote into a host pipe, then its end (a copy out of the
   *  guest). */
  | { readonly type: "host-pipe-data"; readonly pipe: number; readonly bytes: Uint8Array }
  | { readonly type: "host-pipe-close"; readonly pipe: number }
  /** The desktop's multi-MIME clipboard snapshot (null when it has none to give). */
  | {
      readonly type: "clipboard-data";
      readonly id: number;
      readonly data: WaylandClipboardData | null;
    };

export type GreenfieldCursor =
  | { readonly name: string }
  | {
      readonly width: number;
      readonly height: number;
      /** RGBA, `width × height`. */
      readonly data: Uint8ClampedArray;
      readonly hotspotX: number;
      readonly hotspotY: number;
    };

export const surfaceKey = (surface: WaylandSurfaceRef): string =>
  `${surface.client}:${String(surface.id)}`;
