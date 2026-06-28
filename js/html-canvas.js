// html-in-canvas — live-DOM rasterization primitive.
//
// Wraps Chromium's experimental `CanvasRenderingContext2D.drawElementImage`
// (gated behind chrome://flags → "Experimental Web Platform features", or
// launching with `--enable-features=CanvasDrawElement`). The API rasterizes
// a live DOM subtree — shadow roots and all — into a 2D canvas, which is the
// one thing CSS transforms can't give us: a real pixel texture of a window
// that we can then warp (genie), texture onto cube faces, or downscale into a
// taskbar thumbnail.
//
// API shape (verified against Chromium 148–149):
//   • the <canvas> must carry the `layoutsubtree` attribute,
//   • the element passed to drawElementImage MUST be an immediate child of
//     that canvas (the canvas "fallback content" model) — there is no way to
//     capture an element in place, so we have to reparent it, and
//   • the child needs a settled paint record: the API snapshots the canvas's
//     children just before its `paint` event, so we requestPaint() and draw in
//     onpaint (one frame), falling back to a two-frame wait on older builds.
//
// `captureWindow()` hides this dance: it momentarily reparents the LIVE window
// under an on-screen capture canvas positioned exactly over the window, draws,
// then restores it. IMPORTANT: while the element is a canvas child it is
// fallback content — NOT painted at its real spot — so for that one frame the
// source visibly blanks. Callers animating a fully-visible element must cover
// the footprint first (genie's makeWindowCover, the cube's makeDesktopCover).
// Heavy wasm/WebGL apps (DOOM, ScummVM) can lose their GL context across the
// brief detach — capture is best-effort and callers fall back to a non-genie
// path when `isSupported()` is false.

let _supported = null;

// Feature-detect once. drawElementImage only exists on the 2D context
// prototype when the flag is on.
export function isSupported() {
  if (_supported === null) {
    _supported =
      typeof document !== "undefined" &&
      typeof CanvasRenderingContext2D !== "undefined" &&
      "drawElementImage" in CanvasRenderingContext2D.prototype;
  }
  return _supported;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

// Rasterize a live element into a freshly-created canvas sized to its
// bounding box (× devicePixelRatio for crisp HiDPI textures). Returns the
// canvas, or null when unsupported / on error. The element is moved back to
// exactly where it was before resolving.
//
// `opts.rect` overrides the measured bounding box (callers that already have
// a transform-free rect can pass it to avoid a reflow).
export async function captureElement(el, opts = {}) {
  if (!isSupported() || !el || !el.isConnected) return null;

  const rect = opts.rect || el.getBoundingClientRect();
  const w = Math.max(1, Math.ceil(rect.width));
  const h = Math.max(1, Math.ceil(rect.height));
  const dpr = opts.dpr ?? window.devicePixelRatio ?? 1;

  const canvas = document.createElement("canvas");
  canvas.setAttribute("layoutsubtree", "");
  // The backing store is dpr-scaled for a crisp HiDPI capture, but the canvas's
  // CSS box stays at the element's CSS size (below) and we do NOT ctx.scale.
  // With `layoutsubtree`, the reparented element lays out to its own CSS size
  // and drawElementImage renders it SUPERSAMPLED into the larger backing — so
  // the texture is 2× sharp while the on-screen capture still shows at 1× (no
  // zoom). (ctx.scale(dpr) here was the old bug that double-applied dpr and
  // made the capture "zoom in".)
  canvas.width = Math.ceil(w * dpr);
  canvas.height = Math.ceil(h * dpr);
  // The capture canvas must actually be laid out + on-screen for
  // drawElementImage to settle a cached paint record (an opacity:0 / off-screen
  // / visibility:hidden canvas all yield no record), so we lay it exactly over
  // the element — same size, same place. NOTE: the `layoutsubtree` canvas lays
  // out its child but does NOT paint it on screen, so for the ~2 frames the
  // element is detached here it is INVISIBLE at its old spot. Callers animating
  // a fully-visible element (genie minimize, the desktop cube) must lay an
  // opaque cover over that footprint first, or the element visibly blinks out
  // before the effect starts — see makeWindowCover / makeDesktopCover.
  // z-index defaults to the top of the stack (fine for a small window capture).
  // Callers capturing a full-screen layer pass a lower z (e.g. below the
  // taskbar) so the brief on-screen capture doesn't cover other chrome.
  const z = opts.zIndex ?? 2147483647;
  canvas.style.cssText =
    `position:fixed;left:${rect.left}px;top:${rect.top}px;` +
    `width:${w}px;height:${h}px;margin:0;pointer-events:none;z-index:${z}`;

  const parent = el.parentNode;
  const placeholder = document.createComment("cb-capture");
  const savedStyle = el.getAttribute("style");

  try {
    document.body.appendChild(canvas);
    el.replaceWith(placeholder);
    el.style.transform = "none";
    el.style.margin = "0";
    el.style.left = "0";
    el.style.top = "0";
    if (opts.asContainer) {
      // The element is a full-area wrapper whose children are out-of-flow
      // (absolutely-positioned windows/icons). Static layout would collapse it
      // to a zero box and rasterize nothing — so pin it at viewport size and
      // keep it a containing block so the children stay anchored to it.
      el.style.position = "relative";
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    } else {
      // A self-contained element (a window) — let it lay out at the origin.
      el.style.position = "static";
    }
    canvas.appendChild(el);

    const ctx = canvas.getContext("2d");
    // drawElementImage needs the element's paint-record snapshot, which the API
    // records just before the canvas's `paint` event. When the event is
    // available, drive it with requestPaint()/onpaint: it fires as soon as the
    // snapshot is ready — one frame — so the element is detached (and its real
    // spot blank) for half as long as blindly waiting two frames. Builds
    // without the event fall back to the two-frame wait. (drawElementImage /
    // requestPaint are experimental + flag-gated — not in lib.dom yet.)
    const cap = /** @type {any} */ (canvas);
    if (typeof cap.requestPaint === "function" && "onpaint" in cap) {
      await new Promise((resolve, reject) => {
        let settled = false;
        const draw = () => {
          if (settled) return;
          settled = true;
          try {
            /** @type {any} */ (ctx).drawElementImage(el, 0, 0);
            resolve(undefined);
          } catch (e) {
            reject(e);
          }
        };
        cap.onpaint = draw;
        cap.requestPaint();
        // Safety net: if `paint` never fires, draw after two frames anyway.
        nextFrame().then(nextFrame).then(draw);
      });
    } else {
      await nextFrame();
      await nextFrame();
      /** @type {any} */ (ctx).drawElementImage(el, 0, 0);
    }
    return canvas;
  } catch (err) {
    console.warn("[html-canvas] capture failed:", err.message);
    return null;
  } finally {
    // Restore the element to its exact original spot + styling.
    if (placeholder.parentNode) {
      placeholder.replaceWith(el);
    } else if (parent) {
      parent.appendChild(el);
    }
    if (savedStyle === null) el.removeAttribute("style");
    else el.setAttribute("style", savedStyle);
    canvas.remove();
  }
}

// Convenience wrapper that also returns the geometry callers need to place
// the texture back on screen.
export async function captureWindow(win, opts = {}) {
  const rect = opts.rect || win.getBoundingClientRect();
  const canvas = await captureElement(win, { ...opts, rect });
  if (!canvas) return null;
  return { canvas, rect, dpr: opts.dpr || window.devicePixelRatio || 1 };
}
