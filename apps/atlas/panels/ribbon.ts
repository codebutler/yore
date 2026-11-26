// Atlas's strip ribbon: the current plan's route straightened into a vertical
// strip map (spec § "Itinerary panel", Strip ribbon). The layout is ribbon.ts
// (pure); the drawing is ribbon-worker.ts (a painter worker). The canvas is as
// tall as the layout needs, at least the panel, and the panel scrolls it.
//
// Linking: `selectedStep` highlights its stretch of the band and scrolls the
// ribbon to it; a click on the ribbon selects the step that owns the mileage
// there (an item's own step when the click is on one).

import { canvasPainterWorker } from "../../../sdk/gui/canvas-surface.ts";
import { Box, Canvas, type Widget } from "../../../sdk/gui/toolkit.ts";
import { effect, signal, untrack } from "../../../sdk/std/signal.ts";
import type { AtlasContext } from "../context.ts";
import type { Itinerary } from "../itinerary.ts";
import {
  changeSpans,
  layoutRibbon,
  milesToY,
  ribbonHeight,
  stepAtY,
  stepSpan,
  type RibbonItem,
} from "../ribbon.ts";
import type { RibbonFrame } from "../ribbon-worker.ts";
import type { Profile } from "../places/model.ts";
import { routeLine } from "../route-hit.ts";

/** How long the ribbon animates after the Changes change: a fade out and a
 *  fade in (ribbon-worker.ts FADE_S each), with a frame to spare. */
const FADE_MS = 800;

export function buildRibbon(ctx: AtlasContext): Widget {
  const canvas = new Canvas().wFull().cursor("pointer");
  const host = new Box().scrollY().grow().minH(0).wFull().child(canvas);
  const painter = canvasPainterWorker(canvas, new URL("../ribbon-worker.ts", import.meta.url));
  const panelHeight = signal(0);
  // The laid-out plan, kept for clicks.
  let laid: { it: Itinerary; items: RibbonItem[]; profile: Profile | null } | null = null;
  // The plan's elevation profile, from the Places worker (spec ruling 12):
  // for the plan it was asked about, null without the disc.
  const profile = signal<{ plan: unknown; profile: Profile | null } | null>(null);
  host.own(
    effect(() => {
      const plan = ctx.plan.get();
      const places = ctx.places.get();
      const steps = plan?.itinerary.steps ?? [];
      untrack(() => {
        profile.set(null);
        if (!places || !steps.length) return;
        places.profile(routeLine(steps)).then(
          (p) => {
            if (untrack(() => ctx.plan.get()) === plan) profile.set({ plan, profile: p });
          },
          (err: unknown) => {
            console.warn("atlas: the elevation profile could not be read", err);
          },
        );
      });
    }),
  );

  let scrollTop = 0;
  host.onResize(({ id, height }) => {
    if (id === host.id) panelHeight.set(height);
  });
  host.onOwnScroll((e) => {
    scrollTop = e.top;
  });

  // The Changes fade in and out (design 2026-11-22-atlas-time): the canvas
  // animates for a fade's length after they change, then rests.
  let fadeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastChanges: unknown = null;
  host.own(() => {
    if (fadeTimer) clearTimeout(fadeTimer);
  });
  const post = (selected: number | null) => {
    const prof = laid?.profile;
    const items = laid?.items ?? [];
    const changes = untrack(() => ctx.comparison.changes.get());
    const picked = untrack(() => ctx.comparison.selected.get());
    const frame: RibbonFrame = {
      items,
      selection: laid && selected !== null ? stepSpan(laid.it, laid.items, selected) : null,
      ...(prof && prof.low !== null && prof.high !== null
        ? {
            profile: {
              points: prof.samples.map(([m, v]): [number, number | null] => [
                milesToY(items, m),
                v,
              ]),
              low: prof.low,
              high: prof.high,
            },
          }
        : {}),
      changes: laid && changes ? changeSpans(laid.items, changes.rows, picked) : [],
    };
    painter.post(frame);
    if (changes !== lastChanges) {
      lastChanges = changes;
      canvas.animate(true);
      if (fadeTimer) clearTimeout(fadeTimer);
      // Two fades: the old Changes out, then the new in.
      fadeTimer = setTimeout(() => {
        fadeTimer = null;
        canvas.animate(false);
        canvas.refresh();
      }, FADE_MS);
    }
    canvas.refresh();
  };
  host.own(
    effect(() => {
      ctx.comparison.changes.get();
      ctx.comparison.selected.get();
      untrack(() => {
        post(ctx.selectedStep.get());
      });
    }),
  );

  host.own(
    effect(() => {
      const plan = ctx.plan.get();
      const h = panelHeight.get();
      const prof = profile.get();
      if (h <= 0) return;
      const it = plan?.itinerary;
      const p = prof && prof.plan === plan ? prof.profile : null;
      untrack(() => {
        laid =
          it && it.steps.length
            ? { it, items: layoutRibbon(it, h, p?.labels ?? []), profile: p }
            : null;
        canvas.height(laid ? ribbonHeight(laid.items, h) : h);
        post(ctx.selectedStep.get());
      });
    }),
  );
  host.own(
    effect(() => {
      const selected = ctx.selectedStep.get();
      untrack(() => {
        post(selected);
        const span = laid && selected !== null ? stepSpan(laid.it, laid.items, selected) : null;
        // Bring the stretch into view when it is not (a click on it never jumps).
        const h = panelHeight.get();
        if (span && (span[1] < scrollTop || span[0] > scrollTop + h))
          host.scrollTo(0, Math.max(0, (span[0] + span[1]) / 2 - h / 2));
      });
    }),
  );

  canvas.onClick((e) => {
    if (!laid) return;
    const step = stepAtY(laid.it, laid.items, e.y - e.top);
    if (step !== null) ctx.selectedStep.set(step);
  });
  return host;
}
