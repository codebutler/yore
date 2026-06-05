// Marquee widget — the rubber-band selection band (v1 `.cb-marquee` +
// icon-tile.js `wireMarquee`). A consumer (the desktop) DRIVES it: it owns the
// pointer drag (the host pointer source `pc-os/pointer beginDrag`), feeds the
// band geometry into a `rect` signal passed here, and hit-tests its own targets
// via {@link marqueeHits}. This widget is the inert visual half — a `position:
// absolute` dashed band rendered in the consumer's own scene, so it lives in the
// consumer's local stacking context (under all windows, per v1) instead of a
// body-level float.
//
// Why it lives here and not in the platform: a rubber-band is interaction POLICY
// + a styled rect, not host I/O. The platform's only pointer concern is the raw
// drag source; the band, the threshold/snap geometry, and the intersection are
// composed from primitives here. Pure data + pure math — no DOM, no host refs.
import { Box } from "../primitives.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

/** Bounding rect of the selection band (CSS px, consumer-local coordinates). */
export interface MarqueeRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A hit-test candidate: an opaque id + its axis-aligned rect. */
export interface MarqueeTarget {
  /** Stable id returned in the hit-set (e.g. a desktop-icon id). */
  id: string;
  /** Axis-aligned bounding rect in the same coordinate space as the band. */
  rect: { left: number; top: number; right: number; bottom: number };
}

/** Snap `v` to the nearest multiple of `snap`; `snap <= 0` is a no-op. */
function snapToGrid(v: number, snap: number): number {
  if (snap <= 0) return v;
  return Math.round(v / snap) * snap;
}

/**
 * Build the band rect from the gesture's start corner + the current pointer,
 * snapping BOTH corners to `snapPx` (0 = no snap — matches v1 snapCell). Pure.
 */
export function marqueeRect(startX: number, startY: number, x: number, y: number, snapPx = 0): MarqueeRect {
  const x1 = snapToGrid(Math.min(startX, x), snapPx);
  const y1 = snapToGrid(Math.min(startY, y), snapPx);
  const x2 = snapToGrid(Math.max(startX, x), snapPx);
  const y2 = snapToGrid(Math.max(startY, y), snapPx);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/**
 * Ids of every target the band intersects (axis-aligned overlap). Each rect
 * field is `Number()`-coerced before the test, so a hostile getter returning a
 * non-number is defanged to NaN (which passes no comparison). Pure.
 */
export function marqueeHits(rect: MarqueeRect, targets: MarqueeTarget[]): string[] {
  const hits: string[] = [];
  for (const t of targets) {
    const left = Number(t.rect.left);
    const top = Number(t.rect.top);
    const right = Number(t.rect.right);
    const bottom = Number(t.rect.bottom);
    if (rect.x < right && rect.x + rect.w > left && rect.y < bottom && rect.y + rect.h > top) {
      hits.push(String(t.id));
    }
  }
  return hits;
}

// The marquee layer fills its positioned ancestor (the consumer's scene root) so
// the band's `absolute` coordinates read as that ancestor's local space, and
// stays pointer-transparent. z-index 1 lifts the band above sibling content
// (e.g. desktop icons) without escaping the local stacking context.
const LAYER_STYLE: StyleObject = {
  position: "absolute",
  inset: "0",
  pointerEvents: "none",
  zIndex: "1",
};

// v1 `.cb-marquee`: a 1px dashed accent border over a faint accent fill.
const BAND_STYLE: StyleObject = {
  position: "absolute",
  pointerEvents: "none",
  boxSizing: "border-box",
  border: "1px dashed rgb(var(--c-accent) / 0.7)",
  background: "rgb(var(--c-accent) / 0.12)",
};

export interface MarqueeProps {
  /** Reactive band geometry; `null` hides the band (no active gesture). */
  rect: () => MarqueeRect | null;
}

/**
 * The rubber-band selection band. Renders nothing until `rect()` is non-null,
 * then a dashed band at that rect. The consumer owns the drag gesture + the
 * `rect` signal; this is purely the visual.
 */
export function Marquee(props: MarqueeProps): ElementSpec {
  return (
    <Box data-marquee-layer="" style={LAYER_STYLE}>
      {() => {
        const r = props.rect();
        if (!r) return null;
        return (
          <Box
            data-marquee-band=""
            style={{
              ...BAND_STYLE,
              left: `${r.x}px`,
              top: `${r.y}px`,
              width: `${r.w}px`,
              height: `${r.h}px`,
            }}
          />
        );
      }}
    </Box>
  );
}
