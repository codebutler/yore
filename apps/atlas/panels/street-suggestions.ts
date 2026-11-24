// apps/atlas/panels/street-suggestions.ts
// The streets suggested for a field's text (Find's, each stop field's), as
// the routing worker answers them (RouteClient.suggest, address-suggest.ts)
// around the map's centre. Only the answer for the text and edition on
// screen is shown: a late answer for older text never replaces it, and the
// client supersedes the older request in the lane besides.

import { computed, effect, signal, untrack, type ReadSignal } from "../../../sdk/std/signal.ts";
import type { StreetSuggestion, SuggestAnswer } from "../address-suggest.ts";
import type { AtlasContext } from "../context.ts";
import { isSuperseded } from "../route-client.ts";
import { lonLatOfWorld } from "../store.ts";

/**
 * Suggestions for `text` in `lane`; asked while `active` (default always)
 * holds and the text is not empty.
 */
export function streetSuggestions(
  ctx: AtlasContext,
  text: ReadSignal<string>,
  lane: string,
  active?: ReadSignal<boolean>,
): ReadSignal<StreetSuggestion[]> {
  const answer = signal<{ query: string; edition: string; answer: SuggestAnswer } | null>(null);
  effect(() => {
    const q = text.get().trim();
    const edition = ctx.edition.get();
    if (!q || (active && !active.get())) return;
    untrack(() => {
      const view = ctx.engine.currentView();
      const [lon, lat] = lonLatOfWorld(view.cx, view.cy);
      ctx.routeClient
        .suggest(edition, q, { lon, lat }, lane)
        .then((a) => {
          if (!isSuperseded(a)) answer.set({ query: q, edition, answer: a });
        })
        .catch((err: unknown) => {
          console.warn("atlas: street suggestions failed", err);
        });
    });
  });
  return computed(() => {
    const a = answer.get();
    if (!a || a.query !== text.get().trim() || a.edition !== ctx.edition.get()) return [];
    return a.answer.kind === "suggestions" ? a.answer.items : [];
  });
}
