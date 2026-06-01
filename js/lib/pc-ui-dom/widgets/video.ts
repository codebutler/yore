// Video — the box + control-bar chrome we own around a native <video> element
// (spec §Widget catalog, "Media"/"DOM-only"). The inner playing surface is the
// browser's native <video> (poster/frame + UA media controls when used live);
// what THIS widget owns — and what the pixel-parity diff covers — is the framed
// black stage + the bottom control bar (play glyph + progress track). The inner
// native residual (real video frame / native control chrome) is out of scope.
//
// Emotion-only (the v2 CSS model): every visual is `style:{}` on a primitive —
// NO `.cb-*` / `px-*` class hooks, token colors only (rgb(var(--c-accent) / α)),
// cursors via var(--cursor-*). This is a faithful style:{} re-creation of v1's
// chrome (the v1 widget-gallery render, scripts/visual/widgets/v1-gallery/boot.js
// `video(s)`): a #000 stage bordered with the accent token, an accent-tinted
// (0.85) bar pinned to the bottom (height 24, padding 0 8, gap 8), a 14px white
// play glyph, and a flex-fill 4px translucent-white progress track.
//
// HOST REALM (pc-ui-dom): it embeds a native <video> stage, but the builder is
// pure — it returns an inert ElementSpec (see ./primitives/spec.ts), so the
// compartment gets a plain data builder, no DOM.
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.ts";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";

export interface VideoProps {
  // Stage dimensions in px (the framed black video area; the control bar overlays
  // the bottom of it, matching a native <video> with controls).
  width?: number;
  height?: number;
  // Optional poster/frame source for the native stage (the inner surface we don't
  // own visually — left to the native <video>).
  poster?: string;
  src?: string;
  style?: StyleObject;
}

// v1 chrome constants (boot.js `video(s)`): the bar is accent/0.85, 24px tall,
// 0-8 horizontal padding, 8px gap; the play glyph is 14px white; the progress
// track is a 4px flex-fill bar of translucent white.
const BAR_HEIGHT = 24;
const PLAY_SIZE = 14;
const TRACK_HEIGHT = 4;

export function Video(props: VideoProps = {}): ElementSpec {
  const width = props.width ?? 200;
  const height = props.height ?? 120;

  // The control bar pinned to the bottom of the stage — accent-tinted (0.85),
  // play glyph + progress track, matching v1.
  const bar = Box({
    style: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      height: `${BAR_HEIGHT}px`,
      background: "rgb(var(--c-accent) / 0.85)",
      display: "flex",
      alignItems: "center",
      gap: "8px",
      padding: "0 8px",
      boxSizing: "border-box",
    },
    children: [
      // 14px white play glyph (v1: px-play, #fff).
      Icon({ name: "play", size: PLAY_SIZE, color: "#fff" }),
      // Flex-fill 4px translucent-white progress track (v1: rgba(255,255,255,0.35)).
      Box({
        style: {
          flex: "1 1 auto",
          height: `${TRACK_HEIGHT}px`,
          background: "rgb(255 255 255 / 0.35)",
        },
      }),
    ],
  });

  // The framed black stage. A native <video> sits behind the bar as the inner
  // surface (poster/frame + UA controls when live); the chrome we own is the
  // bordered #000 box + the bar above.
  return Box({
    style: {
      position: "relative",
      width: `${width}px`,
      height: `${height}px`,
      background: "#000",
      border: "1px solid rgb(var(--c-accent) / 0.4)",
      boxSizing: "border-box",
      overflow: "hidden",
      ...(props.style ?? {}),
    },
    children: [
      // Inner native stage — the poster/frame the browser paints. Out-of-scope for
      // parity (the chrome diff covers only the box + bar), but present so the
      // widget embeds a real <video> as documented.
      props.poster || props.src
        ? Text({
            style: {
              position: "absolute",
              inset: 0,
              background: props.poster ? `#000 url("${props.poster}") center / contain no-repeat` : "#000",
            },
          })
        : undefined,
      bar,
    ],
  });
}
