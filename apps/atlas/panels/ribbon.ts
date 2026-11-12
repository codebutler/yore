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
import { layoutRibbon, ribbonHeight, stepAtY, stepSpan, type RibbonItem } from "../ribbon.ts";
import type { RibbonFrame } from "../ribbon-worker.ts";

export function buildRibbon(ctx: AtlasContext): Widget {
  const canvas = new Canvas().wFull().cursor("pointer");
  const host = new Box().scrollY().grow().minH(0).wFull().child(canvas);
  const painter = canvasPainterWorker(canvas, new URL("../ribbon-worker.ts", import.meta.url));
  const panelHeight = signal(0);
  // The laid-out plan, kept for clicks.
  let laid: { it: Itinerary; items: RibbonItem[] } | null = null;

  let scrollTop = 0;
  host.onResize(({ id, height }) => {
    if (id === host.id) panelHeight.set(height);
  });
  host.onOwnScroll((e) => {
    scrollTop = e.top;
  });

  const post = (selected: number | null) => {
    const frame: RibbonFrame = {
      items: laid?.items ?? [],
      selection: laid && selected !== null ? stepSpan(laid.it, laid.items, selected) : null,
    };
    painter.post(frame);
    canvas.refresh();
  };

  host.own(
    effect(() => {
      const plan = ctx.plan.get();
      const h = panelHeight.get();
      if (h <= 0) return;
      const it = plan?.itinerary;
      untrack(() => {
        laid = it && it.steps.length ? { it, items: layoutRibbon(it, h) } : null;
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
