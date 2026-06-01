// Video — the box + transport-row chrome we own around a native <video> element
// (spec §Widget catalog, "Media"/"DOM-only"). The inner playing surface is the
// browser's native <video> (poster/frame + UA media controls when used live);
// what THIS widget owns — and what the chrome-only parity diff covers — is the
// framed stage + the transport row beneath it. The inner native residual (real
// video frame / native control chrome) is out of scope.
//
// FAITHFUL to v1's REAL video chrome (audit verdict): v1 has no dedicated Video
// component — the only place v1 shows a video is Flick's stage + transport
// (origin/main:js/apps/flick/template.html + style.css). So this is a style:{}
// re-creation of THAT chrome, matching the v1 widget-gallery reference render
// (scripts/visual/widgets/v1-gallery/boot.js `video(s)`):
//   .flick-body  — grid [stage 1fr] / [transport auto], box-sizing border-box,
//                  background var(--bg-window), border 1px accent/0.4.
//   .flick-stage — #000, flex center, overflow hidden; native <video> inside
//                  (object-fit contain).
//   .flick-transport — a SEPARATE row BELOW the stage (NOT an accent overlay):
//                  display flex, align center, gap 8, padding 6px 8px,
//                  border-top 1px accent/0.4, background var(--bg-button).
//   .flick-btn   — bordered button (1px accent/0.4, var(--bg-window) bg, accent
//                  fg, height 22, padding 0 10, VT323/14, letter-spacing 0.04em)
//                  holding an 11px px-play glyph.
//   .flick-seek-slot — flex:1 holding the seek track: a thin light groove plus
//                  the playback head (the native range thumb parked at value=0),
//                  an accent square pinned to the left of the track.
//   .flick-progress  — right-aligned VT323/14 frame counter (accent/0.85,
//                  letter-spacing 0.04em, min-width 96px), text "— / —".
//
// Emotion-only (the v2 CSS model): every visual is `style:{}` on a primitive —
// NO `.cb-*` / `px-*` class hooks, token colors only (rgb(var(--c-accent) / α),
// var(--bg-*)), cursors via var(--cursor-*). Do not import or reuse v1 CSS.
//
// HOST REALM (pc-ui-dom): it embeds a native <video> stage, but the builder is
// pure — it returns an inert ElementSpec (see ./primitives/spec.ts), so the
// compartment gets a plain data builder, no DOM.
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";

export interface VideoProps {
  // Outer frame dimensions in px (the whole Flick-style body: stage on top, the
  // transport row beneath). The stage takes the 1fr; the transport sizes to its
  // content (~34px) at the bottom.
  width?: number;
  height?: number;
  // Optional poster/frame source for the native stage (the inner surface we
  // don't own visually — left to the native <video>, object-fit:contain).
  poster?: string;
  src?: string;
  style?: StyleObject;
}

// v1 chrome constants (Flick style.css / v1-gallery boot.js `video(s)`).
const TRANSPORT_GAP = "8px";
const TRANSPORT_PAD = "6px 8px";
const BTN_HEIGHT = "22px";
const BTN_PAD = "0 10px";
const PLAY_GLYPH_SIZE = 11; // .flick-play-icon { font-size: 11px } → 1em box
const SEEK_TRACK_HEIGHT = "2px"; // the native range groove the v1 gallery renders (a thin light track)
const PLAYHEAD_W = "10px"; // native range thumb the v1 gallery shows at value=0 (left of the track)
const PLAYHEAD_H = "14px";
const PROGRESS_MIN_WIDTH = "96px";

export function Video(props: VideoProps = {}): ElementSpec {
  const width = props.width ?? 200;
  const height = props.height ?? 120;

  // .flick-stage — #000 box, flex-centered, clipping; the native <video> sits
  // inside as the inner surface (poster/frame; out of scope for the chrome diff).
  const stage = (
    <Box
      style={{
        background: "#000",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        minHeight: "0", // 1fr grid track must be allowed to shrink
      }}
    >
      {props.poster || props.src ? (
        <Box
          style={{
            width: "100%",
            height: "100%",
            background: props.poster ? `#000 url("${props.poster}") center / contain no-repeat` : "#000",
          }}
        />
      ) : undefined}
    </Box>
  );

  // .flick-btn — bordered VT323 button holding the play glyph (11px, accent).
  const playBtn = (
    <Box
      style={{
        height: BTN_HEIGHT,
        padding: BTN_PAD,
        border: "1px solid rgb(var(--c-accent) / 0.4)",
        background: "var(--bg-window)",
        color: "rgb(var(--c-accent))",
        fontFamily: "'VT323', monospace",
        fontSize: "14px",
        letterSpacing: "0.04em",
        lineHeight: "1",
        cursor: "var(--cursor-pointer)",
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        boxSizing: "border-box",
      }}
    >
      {/* px-play glyph; follows the button's accent color (currentColor default). */}
      <Icon name="play" size={PLAY_GLYPH_SIZE} />
    </Box>
  );

  // .flick-seek-slot — flex:1, holding the seek track. The v1 gallery renders a
  // native <input type=range> here, so its CHROME = a thin light groove with the
  // playback head (the native range thumb) parked at the left at value=0. We
  // re-create both: a relative track row carrying (1) the thin groove and (2) the
  // playhead — an accent-filled square at the left edge, vertically centered in
  // the row (matching the v1 reference: a ~10×14 thumb over a 2px groove).
  const seekSlot = (
    <Box
      data-seek=""
      style={{
        flex: "1 1 auto",
        position: "relative",
        display: "flex",
        alignItems: "center",
        minHeight: PLAYHEAD_H, // reserve the playhead's height so the row doesn't collapse to the groove
      }}
    >
      {/* the native range groove — a thin light track spanning the slot */}
      <Box
        style={{
          flex: "1 1 auto",
          height: SEEK_TRACK_HEIGHT,
          background: "rgb(var(--c-accent) / 0.18)",
          border: "1px solid rgb(var(--c-accent) / 0.4)",
          boxSizing: "border-box",
        }}
      />
      {/* the playback head — the native range thumb at value=0, an accent square
          pinned to the left of the track and centered on the groove */}
      <Box
        data-playhead=""
        style={{
          position: "absolute",
          left: "0",
          top: "50%",
          transform: "translateY(-50%)",
          width: PLAYHEAD_W,
          height: PLAYHEAD_H,
          background: "rgb(var(--c-accent))",
          border: "1px solid rgb(var(--c-accent) / 0.55)",
          boxSizing: "border-box",
          pointerEvents: "none",
        }}
      />
    </Box>
  );

  // .flick-progress — right-aligned frame counter "— / —".
  const progress = (
    <Text
      style={{
        fontFamily: "'VT323', monospace",
        fontSize: "14px",
        color: "rgb(var(--c-accent) / 0.85)",
        letterSpacing: "0.04em",
        minWidth: PROGRESS_MIN_WIDTH,
        textAlign: "right",
        lineHeight: "1",
        flex: "0 0 auto",
      }}
    >
      — / —
    </Text>
  );

  // .flick-transport — the row BELOW the stage (bg-button, top border).
  const transport = (
    <Box
      style={{
        display: "flex",
        alignItems: "center",
        gap: TRANSPORT_GAP,
        padding: TRANSPORT_PAD,
        borderTop: "1px solid rgb(var(--c-accent) / 0.4)",
        background: "var(--bg-button)",
        boxSizing: "border-box",
      }}
    >
      {playBtn}
      {seekSlot}
      {progress}
    </Box>
  );

  // .flick-body — grid: stage (1fr) over transport (auto).
  return (
    <Box
      style={{
        width: `${width}px`,
        height: `${height}px`,
        display: "grid",
        gridTemplateRows: "1fr auto",
        boxSizing: "border-box",
        background: "var(--bg-window)",
        border: "1px solid rgb(var(--c-accent) / 0.4)",
        overflow: "hidden",
        ...props.style,
      }}
    >
      {stage}
      {transport}
    </Box>
  ) as ElementSpec;
}
