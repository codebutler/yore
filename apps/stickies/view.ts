// Stickies body view — the toolkit widgets for ONE sticky window's content
// (the read-only banner + the note textarea). Everything ELSE about a
// sticky (mounting, geometry persistence, the color/pin/rename/delete
// context menu, dual-adopted window CSS) is window lifecycle driven by
// index.ts (DOM-free) + stickies-window.ts (also DOM-free, over the
// focused platform seams) — this file only builds the body and exposes a
// small imperative handle for index.ts to drive.
//
// Colors: the paper/ink/line custom properties (--sticky-paper,
// --sticky-ink, --sticky-line-color) are set INLINE on the window HOST
// by stickies-window.ts (palette data in colors.ts) and inherit through
// the shadow boundary for free (custom properties cross shadow roots), so
// the renderer's opaque paper/ruled-note recipes consume them after inheritance
// crosses the shadow boundary — no app stylesheet at all (the window window
// rides the system paper skin in sdk/gui/window-surface.ts's FRAME_CSS).

import { computed, effect, onCleanup, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  TextArea,
  Text,
  accentColor as accent,
  foregroundColor as fg,
  px,
  transparentColor,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import { Canvas, Surface } from "../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { canvasPicture, recordPicture } from "../../sdk/gui/canvas-surface.ts";
import { Blur, Gradient, Paint, Path, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";
import {
  DOG_EAR,
  DOG_EAR_HOVER,
  blendPose,
  peelAt,
  restingPose,
  showsBack,
  tornPose,
  poseParts,
  type Pose,
  restingPointer,
  tears,
  type Peel,
  type Point,
} from "./peel.ts";

type Rgb = readonly [number, number, number];

export interface SheetLook {
  paper: Rgb;
  line: Rgb;
  ink: Rgb;
}

/** A sheet that was torn off: the new note's body on the desktop (where
 *  the sheet flies), whether its writing is `saved` (the sheet stays on the
 *  pad if not; the user may be asked first), and `land`, called once it is
 *  there, which makes the note and settles when it is open. */
export interface TearOff {
  body: { x: number; y: number; w: number; h: number };
  saved: Promise<boolean>;
  land(): Promise<unknown>;
}

export type StickyBodyHandle = MountedView<StickyBodyViewControls>;

interface StickyBodyViewControls {
  root: Window;
  setValue(v: string): void;
  getValue(): string;
  focusEnd(): void;
  /** Redraws the curled corner (after the paper's colour or theme changed). */
  repaintPeel(): void;
}

export interface StickyBodyOpts {
  readOnly: ReadSignal<boolean>;
  /** Whether the sticky's window has the focus; the corner shows only then. */
  active: ReadSignal<boolean>;
  onInput: (value: string) => void;
  onBlur: () => void;
  /** The sheet's paper and ruled-line colours now (the fresh sheet under a peel). */
  sheet: () => SheetLook;
  /** The corner was pulled off: tear the sheet away at this point in the
   *  window's viewport, answering where it lands (null: it doesn't).
   *  Absent on phones, where there is no corner. */
  onTearOff?: (at: Point) => TearOff | null;
  mobileCard?: {
    label: ReadSignal<string>;
    onPrevious: () => void;
    onNext: () => void;
    onClose: () => unknown;
  };
}

function stickyBodyView(cx: ViewCx, opts: StickyBodyOpts): StickyBodyViewControls {
  const banner = new Text()
    .text("Read only")
    .flexNone()
    .padX(10)
    .padY(4)
    // fg-tinted wash, not raw black: the sticky paper flips DARK in dark
    // mode (--sticky-paper, style.css), so the banner tint must flip with
    // the theme to stay visible on the dark paper.
    .background(fg(0.08))
    .borderBottom(fg(0.2))
    .size(13)
    .lineHeight(1.2)
    .bindHidden(computed(() => !opts.readOnly.get()));

  const area = new TextArea()
    .ruledNote()
    .spellcheck(false)
    .bindReadOnly(opts.readOnly)
    .grow()
    .minH(0)
    .onInput(opts.onInput)
    .onBlur(() => {
      opts.onBlur();
    });

  const root = cx.window;
  root.flexCol().fill().paperSkin();
  if (opts.mobileCard) {
    const card = opts.mobileCard;
    const cardButton = (icon: string, label: string, onClick: () => unknown) =>
      new Button()
        .look("icon")
        .icon(icon)
        .iconSize(16)
        .ariaLabel(label)
        .tooltip(label)
        .w(44)
        .h(44)
        .flexNone()
        .rounded(0)
        .background(accent(0.22))
        .border(accent(0.75))
        .foreground(accent())
        .onClick(onClick);
    root.child(
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .padX(8)
        .padY(5)
        .flexNone()
        .borderBottom(accent(0.75))
        .repeatingLinearGradient(0, [
          { color: transparentColor(), position: px(0) },
          { color: transparentColor(), position: px(1) },
          { color: accent(0.5), position: px(1) },
          { color: accent(0.5), position: px(2) },
        ])
        .child(
          new Box()
            .flexRow()
            .items("center")
            .grow()
            .minW(0)
            .child(
              new Text()
                .bindText(card.label)
                .inlineFlex()
                .maxW("100%")
                .ellipsis()
                .font("'VT323', monospace")
                .size(18)
                .uppercase()
                .padX(6)
                .background(accent(0.22))
                .foreground(accent()),
            ),
        )
        .child(cardButton("chevron-left", "Previous sticky", card.onPrevious))
        .child(cardButton("chevron-right", "Next sticky", card.onNext))
        .child(cardButton("close", "Close sticky", card.onClose)),
    );
  }
  const sheet = new Box().relative().flexCol().grow().minH(0).child(area);
  const repaintPeel = opts.onTearOff
    ? addPeel(sheet, opts, opts.onTearOff, () => area.getValue())
    : () => {};
  root.child(banner).child(sheet);

  return {
    root,
    setValue: (v) => area.value(v),
    getValue: () => area.getValue(),
    focusEnd: () => {
      area.focus();
    },
    repaintPeel,
  };
}

// ── The page peel ────────────────────────────────────────────────────
// The sheet's bottom-left corner is dog-eared. Drag it and the page folds
// back after the pointer (peel.ts has the geometry); let go far enough and
// the sheet tears off the pad. The fold is a picture on a canvas over the
// note that takes no presses; only the corner's grip does.

const GRIP = 30;
const SPRING_MS = 140;

function shade(rgb: Rgb, by: number): Color {
  const f = (v: number) =>
    Math.round(Math.max(0, Math.min(255, by >= 0 ? v + (255 - v) * by : v * (1 + by))));
  return Color.rgb(f(rgb[0]), f(rgb[1]), f(rgb[2]));
}

function polygon(points: readonly Point[]): Path {
  const path = new Path();
  points.forEach((q, i) => (i === 0 ? path.moveTo(q.x, q.y) : path.lineTo(q.x, q.y)));
  return path.close();
}

// The note's ruling (TextArea.ruledNote(): 16px type at 1.5 line height,
// the first rule 8px down), so the sheet under a peel is ruled the same.
const RULE_TOP = 8;
const RULE_STEP = 24;

function paintPeel(painter: Painter, peel: Peel, look: SheetLook, height: number): void {
  const rgb = look.paper;
  // Light catches the back of the flap; on dark paper only a little, or
  // the flap reads as grey card.
  const luma = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  const lit = luma < 0.5 ? 0.3 : 1;
  const [a, b] = peel.fold;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const n = peel.normal;
  // How far the flap reaches past the fold, for the gradients' length.
  const reach = Math.max(8, ...peel.flap.map((q) => (q.x - mid.x) * n.x + (q.y - mid.y) * n.y));
  // The fresh sheet underneath, darkest under the fold where the flap
  // shades it. It hides the note's text that went with the lifted part.
  const under = polygon(peel.lifted);
  painter.drawPath(under, new Paint().fill().color(shade(rgb, 0)));
  painter.drawPath(
    under,
    new Paint()
      .fill()
      .shader(
        Gradient.linear(
          mid.x,
          mid.y,
          mid.x - n.x * Math.min(reach, 60),
          mid.y - n.y * Math.min(reach, 60),
          [shade(rgb, -0.22), shade(rgb, 0)],
        ),
      ),
  );
  painter.save();
  painter.clipPath(under);
  const rule = new Paint().fill().color(Color.rgb(look.line[0], look.line[1], look.line[2]));
  for (let y = RULE_TOP + RULE_STEP; y <= height; y += RULE_STEP) {
    painter.drawRect(0, y - 1, 10_000, 1, rule);
  }
  painter.restore();
  // The flap's shadow, then the flap: the back of the sheet, lit along
  // the fold and curling into shade at its tip.
  const flap = polygon(peel.flap);
  const soft = Math.max(1, Math.min(4, reach / 8));
  painter.save();
  painter.translate(n.x * soft * 0.6, n.y * soft * 0.6 + soft * 0.4);
  painter.drawPath(
    flap,
    new Paint()
      .fill()
      .color(Color.rgb(0, 0, 0))
      .alpha(0.3)
      .maskFilter(new Blur(soft)),
  );
  painter.restore();
  painter.drawPath(
    flap,
    new Paint()
      .fill()
      .shader(
        Gradient.linear(
          mid.x,
          mid.y,
          mid.x + n.x * reach,
          mid.y + n.y * reach,
          [shade(rgb, -0.1), shade(rgb, 0.5 * lit), shade(rgb, 0.3 * lit), shade(rgb, -0.15)],
          [0, 0.3, 0.75, 1],
        ),
      ),
  );
  painter.drawPath(flap, new Paint().stroke(0.75).color(shade(rgb, -0.35)).alpha(0.7));
}

const FLIP_MS = 420;
/** How long a sheet is held where it was let go while its writing is saved. */
const HOLD_MS = 250;
/** How long a newly opened window takes to fade in (measured: under 200 ms). */
const REVEAL_MS = 300;
const HAND = new Font("handwriting", 16);
/** How far the sheet rises off the desktop mid-flight, in pixels. */
const LIFT = 14;

function rgbColor(rgb: Rgb): Color {
  return Color.rgb(rgb[0], rgb[1], rgb[2]);
}

function paintRules(painter: Painter, w: number, h: number, look: SheetLook): void {
  const rule = new Paint().fill().color(rgbColor(look.line));
  for (let y = RULE_TOP + RULE_STEP; y <= h; y += RULE_STEP) painter.drawRect(0, y - 1, w, 1, rule);
}

/** The pad's next sheet, blank, where the torn one was. */
function paintFreshSheet(painter: Painter, at: Point, w: number, h: number, look: SheetLook): void {
  painter.save();
  painter.translate(at.x, at.y);
  painter.drawRect(0, 0, w, h, new Paint().fill().color(rgbColor(look.paper)));
  paintRules(painter, w, h, look);
  painter.restore();
}

/** The torn sheet in flight: its back while it still faces down, its
 *  ruled front once it has turned over (the writing on it is a widget, so
 *  the browser draws it exactly as it draws the note's). `rise` lifts it
 *  off the desktop (0 to 1), which the shadow shows. */
function paintFlyingSheet(
  painter: Painter,
  pose: Pose,
  rise: number,
  w: number,
  h: number,
  look: SheetLook,
): void {
  const rgb = look.paper;
  const lift = LIFT * rise;
  painter.save();
  painter.translate(4 + 6 * rise, 6 + 10 * rise);
  painter.concat(pose.a, pose.b, pose.c, pose.d, pose.e, pose.f - lift);
  painter.drawRect(
    0,
    0,
    w,
    h,
    new Paint()
      .fill()
      .color(Color.rgb(0, 0, 0))
      .alpha(0.18 + 0.12 * rise)
      .maskFilter(new Blur(3 + 5 * rise)),
  );
  painter.restore();
  painter.save();
  painter.concat(pose.a, pose.b, pose.c, pose.d, pose.e, pose.f - lift);
  painter.clipRect(0, 0, w, h);
  if (showsBack(pose)) {
    painter.drawRect(
      0,
      0,
      w,
      h,
      new Paint().fill().shader(Gradient.linear(0, 0, w, h, [shade(rgb, 0.3), shade(rgb, -0.08)])),
    );
  } else {
    painter.drawRect(0, 0, w, h, new Paint().fill().color(rgbColor(rgb)));
    paintRules(painter, w, h, look);
  }
  painter.drawRect(0, 0, w, h, new Paint().stroke(1).color(shade(rgb, -0.3)).alpha(0.5));
  painter.restore();
}

/** Adds the peelable corner to `sheet`; answers its repaint. */
function addPeel(
  sheet: Box,
  opts: StickyBodyOpts,
  onTearOff: (at: Point) => TearOff | null,
  text: () => string,
): () => void {
  // The corner is there to be pulled only on the note you are using, and
  // never on a read-only one.
  const tucked = computed(() => opts.readOnly.get() || !opts.active.get());
  const canvas = new Canvas().absolute().left(0).top(0).noPointer();
  const grip = new Box()
    .absolute()
    .left(0)
    .bottom(0)
    .w(GRIP)
    .h(GRIP)
    .cursor("grab")
    .tooltip("Drag to tear off this sheet")
    .bindHidden(tucked);
  sheet.child(canvas).child(grip);

  let size = { w: 0, h: 0 };
  let hover = false;
  let at: Point | null = null; // where the corner is now, null at rest
  let spring: ReturnType<typeof setTimeout> | null = null;
  let drag: { pointerId: number; left: number; bottom: number } | null = null;
  let tearing = false;
  let gone = false;
  /** Asked after a wait, in which it may have gone. */
  const isGone = () => gone;

  // While the sheet is in hand it is drawn on a layer over the whole
  // desktop, so the flap can hang past the note's edge; at rest it is drawn
  // inside the note. `origin` is the sheet's top-left on that layer.
  let lift: { surface: Surface; canvas: Canvas; w: number; h: number } | null = null;
  let origin: Point = { x: 0, y: 0 };
  // The torn sheet's flight, drawn on the lifted layer instead of the peel.
  let flight: ((painter: Painter) => void) | null = null;

  const picture = (target: Canvas, w: number, h: number, draw: (painter: Painter) => void) => {
    canvasPicture(target, recordPicture(w, h, draw));
  };

  const paint = () => {
    const { w, h } = size;
    if (!(w > 0 && h > 0)) return;
    const resting = tucked.get()
      ? null
      : restingPointer(h, hover || drag ? DOG_EAR_HOVER : DOG_EAR);
    const peel = peelAt(w, h, at ?? resting ?? { x: 0, y: h });
    const look = opts.sheet();
    const draw = (painter: Painter) => {
      if (peel) paintPeel(painter, peel, look, h);
    };
    if (!lift) {
      picture(canvas, w, h, draw);
      return;
    }
    picture(canvas, w, h, () => {});
    if (lift.w > 0 && lift.h > 0) {
      picture(
        lift.canvas,
        lift.w,
        lift.h,
        flight ??
          ((painter) => {
            painter.translate(origin.x, origin.y);
            draw(painter);
          }),
      );
    }
  };

  const raise = () => {
    if (lift) return;
    const layer = new Canvas().absolute().left(0).top(0).noPointer();
    const surface = new Surface({ shadow: false })
      .fixed()
      .inset(0)
      .z(10000)
      .pointerEvents("none")
      .child(layer);
    const raised = { surface, canvas: layer, w: 0, h: 0 };
    surface.onResize((r) => {
      if (r.id !== surface.id) return;
      raised.w = Math.round(r.width);
      raised.h = Math.round(r.height);
      layer.w(raised.w).h(raised.h);
      paint();
    });
    surface.open(desktopEnvironment());
    lift = raised;
  };

  const lower = () => {
    if (!lift) return;
    const raised = lift;
    lift = null;
    paint();
    raised.surface.close();
  };

  const springBack = () => {
    const from = at;
    if (spring) clearTimeout(spring);
    if (!from) {
      lower();
      return;
    }
    const to = restingPointer(size.h, hover ? DOG_EAR_HOVER : DOG_EAR);
    const started = Date.now();
    const step = () => {
      const t = Math.min(1, (Date.now() - started) / SPRING_MS);
      const e = 1 - (1 - t) ** 3;
      at = t >= 1 ? null : { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
      if (at) paint();
      else lower();
      spring = at ? setTimeout(step, 16) : null;
    };
    step();
  };

  // The torn sheet turns over and settles where its note will open; the
  // pad under it is already a fresh sheet. Then the note is made, and the
  // layer stays up until it is open, so neither the pad's old writing nor
  // an empty desktop shows.
  const fly = (from: Pose, torn: TearOff, writing: string, landed: () => void) => {
    const { w, h } = size;
    const look = opts.sheet();
    const to = restingPose(w, h, torn.body);
    const pad = origin;
    const started = Date.now();
    // The writing rides on the sheet as a Text set like the note's
    // (TextArea.ruledNote(): 16px Comic Neue, 1.5 line height, 12px and 8px
    // in), turned by three nested boxes: rotate, scale (a negative scale is
    // the mirror), rotate — any pose of the flip is those three.
    const words = new Text(writing)
      .font(HAND)
      .lineHeight(1.5)
      .preWrap()
      .foreground(rgbColor(look.ink))
      .absolute()
      .left(12)
      .top(RULE_TOP)
      .w(Math.max(0, w - 24))
      .noPointer();
    const box = () =>
      new Box().absolute().left(0).top(0).w(w).h(h).transformOrigin(0, 0).noPointer();
    const inner = box().clip().child(words);
    const middle = box().child(inner);
    const outer = box().child(middle);
    lift?.surface.child(outer);
    const pose = (p: Pose, rise: number) => {
      const parts = poseParts(p);
      const deg = (r: number) => (r * 180) / Math.PI;
      outer
        .left(p.e)
        .top(p.f - LIFT * rise)
        .rotate(deg(parts.outer));
      middle.scale(parts.scaleX, parts.scaleY);
      inner.rotate(deg(parts.inner));
      words.hidden(showsBack(p));
    };
    const finish = () => {
      flight = null;
      outer.dispose();
      lower();
      landed();
    };
    const step = () => {
      const t = Math.min(1, (Date.now() - started) / FLIP_MS);
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const now = blendPose(from, to, eased);
      const rise = Math.sin(Math.PI * t);
      flight = (painter) => {
        paintFreshSheet(painter, pad, w, h, look);
        paintFlyingSheet(painter, now, rise, w, h, look);
      };
      pose(now, rise);
      paint();
      if (t < 1) {
        spring = setTimeout(step, 16);
        return;
      }
      spring = null;
      // Hold the landed sheet while the new window fades in under it, then
      // let it go: it is the note, drawn the same way, so nothing changes.
      void torn.land().finally(() => {
        spring = setTimeout(() => {
          spring = null;
          finish();
        }, REVEAL_MS);
      });
    };
    step();
  };

  // The sheet leaves once its writing is saved. If that takes longer, the user
  // may be asked whose text stays, on the pad: the sheet goes back meanwhile,
  // out of the question's way, and the note is made without the flight.
  const tear = async (from: Pose, torn: TearOff, writing: string) => {
    const held = new Promise<null>((resolve) => {
      setTimeout(() => {
        resolve(null);
      }, HOLD_MS);
    });
    const saved = await Promise.race([torn.saved, held]);
    if (gone) return;
    if (saved) {
      at = null;
      await new Promise<void>((resolve) => {
        fly(from, torn, writing, resolve);
      });
      return;
    }
    springBack();
    if (saved === null && (await torn.saved) && !isGone()) await torn.land();
  };

  sheet.onResize((r) => {
    if (r.id !== sheet.id) return;
    size = { w: Math.round(r.width), h: Math.round(r.height) };
    canvas.w(size.w).h(size.h);
    paint();
  });

  grip.onPointer((p) => {
    if (opts.readOnly.get()) return undefined;
    switch (p.phase) {
      case "enter":
      case "leave":
        hover = p.phase === "enter";
        if (!drag) paint();
        return undefined;
      case "down": {
        if (p.button !== 0 || tearing) return undefined;
        if (spring) clearTimeout(spring);
        grip.capturePointer(p.pointerId);
        grip.cursor("grabbing");
        drag = {
          pointerId: p.pointerId,
          left: p.bounds.left,
          bottom: p.bounds.top + p.bounds.height,
        };
        origin = { x: drag.left, y: drag.bottom - size.h };
        at = { x: p.clientX - drag.left, y: size.h - (drag.bottom - p.clientY) };
        raise();
        paint();
        return { type: "prevent-default" };
      }
      case "move":
        if (!drag || p.pointerId !== drag.pointerId) return undefined;
        at = { x: p.clientX - drag.left, y: size.h - (drag.bottom - p.clientY) };
        paint();
        return undefined;
      case "up":
      case "cancel": {
        if (!drag || p.pointerId !== drag.pointerId) return undefined;
        drag = null;
        grip.cursor("grab");
        const end = at;
        if (p.phase === "up" && end && tears(size.w, size.h, end)) {
          const writing = text();
          const torn = onTearOff({ x: p.clientX, y: p.clientY });
          const from = tornPose(size.h, end, origin);
          if (torn && from) {
            tearing = true;
            void tear(from, torn, writing).finally(() => {
              tearing = false;
            });
          } else {
            at = null;
            lower();
          }
        } else {
          springBack();
        }
        return undefined;
      }
    }
  });

  // Show or tuck the corner as the note gains or loses the focus (or
  // becomes read-only). A drag in progress keeps it.
  effect(() => {
    tucked.get();
    if (!drag && !at) paint();
  });
  onCleanup(() => {
    gone = true;
    if (spring) clearTimeout(spring);
    lift?.surface.close();
    lift = null;
  });
  return paint;
}

export function buildStickyBody(window: Window, opts: StickyBodyOpts): StickyBodyHandle {
  return mountView(window, (cx) => stickyBodyView(cx, opts));
}
