// sdk/platform/iframe-host.ts — the same-origin "player iframe" capability
// (#627 Phase 3 §5 territory, minimally designed per Eric's decision 6: no
// spec section pre-exists for this one, so this module + its two consumers
// ARE the design). Retro (EmulatorJS) and Flash (Ruffle) each sandbox a
// heavy, DOM-injecting third-party emulator inside its own same-origin
// iframe document (player.html) and drive it entirely over postMessage,
// swapping in a fresh iframe per ROM/movie load — neither engine can
// hot-swap content in place (see each app's `*-window.ts` header). This
// module absorbs the HOST-SIDE half of that pattern: iframe element
// creation/mount/removal, and the postMessage handshake's origin + source-
// window verification — so a program-layer driver never names
// `HTMLIFrameElement`, `Window`, or `MessageEvent`.
//
// The GUEST side (the scripts that run INSIDE the iframe, e.g. retro's
// player.ts) gets the bottom-of-file `blockRemoteRequests` /
// `sendToParent` / `onParentMessage` helpers — the "post a typed message to
// the parent, guard fetch/XHR against ever leaving pc" boilerplate every
// player script needs, now written once instead of hand-rolled per engine
// (it was a byte-identical copy between retro/player.ts and flash/player.ts
// before this landed). A guest script's engine-specific glue (EmulatorJS's
// window-global config, Ruffle's `<script>` injection) still stays a
// DOM-typed driver in its own right — it's the standalone compilation root
// player.html loads directly (`<script type="module" src="player.ts">`),
// never imported by anything above it, so "DOM-free program" doesn't apply
// to it the way it does to a `.hostEl()` driver; what this module buys it is
// a smaller, shared surface instead of hand-rolled duplication.

import { El, createEl, type Dispose } from "./dom.ts";

/** The host-side send half of a booted player frame. */
export interface FramePost {
  /** Post `msg` to the iframe's `contentWindow`, targeted at this
   *  document's own origin (pc never posts cross-origin). `transfer` moves
   *  (not copies) a large payload — a ROM/movie `ArrayBuffer`. */
  post(msg: unknown, transfer?: Transferable[]): void;
}

export interface PlayerFrameHost {
  /** (Re)boot a fresh `<iframe src>`, replacing any previous one — the
   *  "fresh iframe per load" pattern neither EmulatorJS nor Ruffle can
   *  avoid (see the module header). `onMessage` receives every same-origin
   *  message whose `source` is THIS booted iframe's `contentWindow`; a
   *  message from a since-replaced/removed frame (or any other origin) is
   *  silently dropped — a stale handler from a prior load can never fire
   *  again once a newer `boot()` has run. Returns the send side scoped to
   *  this same boot. */
  boot(src: string, onMessage: (msg: unknown) => void): FramePost;
  /** Remove the current iframe (if any) and stop delivering its messages —
   *  does not remove the host's OWN element from its parent. */
  clear(): void;
  /** `clear()` plus release the window `message` listener — call once, when
   *  the owning app/window tears down. */
  teardown(): void;
}

/** Create a player-frame host appended into `attach` (an already-built El —
 *  the driver's own stage box, same posture as `EngineHost`'s `attach`).
 *  `frameClass` is the CSS class stamped on each booted `<iframe>` (the
 *  driver's own stylesheet targets it, e.g. `.retro-frame` / `.fl-frame`). */
export function createPlayerFrameHost(attach: El, frameClass: string): PlayerFrameHost {
  let frame: El | null = null;
  let deliver: ((msg: unknown) => void) | null = null;

  // ONE listener for the host's lifetime (not re-registered per boot, unlike
  // the hand-rolled per-app version this replaces) — `frame`/`deliver` are
  // swapped by `boot()`/`clear()`, so a message from a torn-down iframe is
  // dropped by the `e.source` check below before `deliver` is ever reached.
  const onWindowMessage = (e: MessageEvent) => {
    if (!deliver || !frame) return;
    if (e.origin !== location.origin) return;
    if (e.source !== (frame.raw as HTMLIFrameElement).contentWindow) return;
    deliver(e.data);
  };
  window.addEventListener("message", onWindowMessage);

  function clear(): void {
    deliver = null;
    frame?.remove();
    frame = null;
  }

  function boot(src: string, onMessage: (msg: unknown) => void): FramePost {
    clear();
    const el = createEl("iframe");
    el.addClass(frameClass);
    attach.append(el);
    el.attr("src", src);
    frame = el;
    deliver = onMessage;
    return {
      post(msg, transfer) {
        (el.raw as HTMLIFrameElement).contentWindow?.postMessage(
          msg,
          location.origin,
          transfer || [],
        );
      },
    };
  }

  return {
    boot,
    clear,
    teardown(): void {
      clear();
      window.removeEventListener("message", onWindowMessage);
    },
  };
}

// ── guest side (runs INSIDE the iframe document) ────────────────────────

/** Block every cross-origin fetch/XHR from this document — pc is fully
 *  self-contained (see CLAUDE.md's "No remote dependencies"), and a
 *  vendored emulator may still try to phone home (EmulatorJS has an update
 *  check + a missing-core CDN failsafe). A blocked `fetch` resolves to a
 *  quiet 404 (matching a real miss, so upstream code that only checks
 *  `.ok` doesn't throw a page error); a blocked `XMLHttpRequest.open`
 *  throws synchronously. Call once, at the top of a guest script's IIFE. */
export function blockRemoteRequests(): void {
  function isRemote(url: string): boolean {
    try {
      const u = new URL(url, window.location.href);
      return (
        (u.protocol === "http:" || u.protocol === "https:") && u.origin !== window.location.origin
      );
    } catch {
      return false;
    }
  }
  const realFetch = window.fetch.bind(window);
  window.fetch = function (url: RequestInfo | URL, opts?: RequestInit): Promise<Response> {
    if (typeof url === "string" && isRemote(url)) {
      console.warn("Blocked remote fetch:", url);
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return realFetch(url, opts);
  };
  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    if (typeof url === "string" && isRemote(url)) {
      throw new Error("Remote fetch disabled (pc is self-contained)");
    }
    (realOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
  };
}

/** Post a message to the parent frame — the guest half of the handshake,
 *  targeted at this document's own origin. */
export function sendToParent(msg: unknown): void {
  window.parent.postMessage(msg, window.location.origin);
}

/** Listen for same-origin messages sent to this (guest, in-iframe) window;
 *  `fn` receives the raw payload data, never a `MessageEvent`. Returns a
 *  disposer. */
export function onParentMessage(fn: (msg: unknown) => void): Dispose {
  const listener = (e: MessageEvent) => {
    if (e.origin !== window.location.origin) return;
    fn(e.data);
  };
  window.addEventListener("message", listener);
  return () => window.removeEventListener("message", listener);
}
