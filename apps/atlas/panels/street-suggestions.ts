// apps/atlas/panels/street-suggestions.ts
// The streets suggested for a field's text (Find's, each stop field's), as
// the routing worker answers them (RouteClient.suggest, address-suggest.ts)
// around the map's centre. Only the answer for the text and edition on
// screen is shown: a late answer for older text never replaces it, and the
// client supersedes the older request in the lane besides. An answer that
// stopped at its bounds (`more`: states left unread) is asked again, so a
// pause in typing lets the rest of the country come in.

import { computed, effect, signal, untrack, type ReadSignal } from "../../../sdk/std/signal.ts";
import type { StreetSuggestion, SuggestAnswer } from "../address-suggest.ts";
import type { AtlasContext } from "../context.ts";
import { isSuperseded } from "../route-client.ts";
import { lonLatOfWorld } from "../store.ts";

/** Times an answer that stopped at its bounds is asked again for the same text. */
const MORE_ROUNDS = 20;
/** How long the text must stay before an answer that stopped is asked again, ms. */
const MORE_PAUSE_MS = 150;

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
  const ask = (q: string, edition: string, round: number): void => {
    const view = ctx.engine.currentView();
    const [lon, lat] = lonLatOfWorld(view.cx, view.cy);
    ctx.routeClient
      .suggest(edition, q, { lon, lat }, lane)
      .then((a) => {
        if (isSuperseded(a)) return;
        answer.set({ query: q, edition, answer: a });
        // An answer that stopped at its bounds goes on once typing pauses
        // (asking at once would hold up the next keystroke's answer
        // behind it in the worker), while the text stays.
        const still = (): boolean =>
          untrack(() => text.get().trim()) === q && untrack(() => ctx.edition.get()) === edition;
        if (a.kind === "suggestions" && a.more && still() && round < MORE_ROUNDS)
          setTimeout(() => {
            if (still()) ask(q, edition, round + 1);
          }, MORE_PAUSE_MS);
      })
      .catch((err: unknown) => {
        console.warn("atlas: street suggestions failed", err);
      });
  };
  effect(() => {
    const q = text.get().trim();
    const edition = ctx.edition.get();
    if (!q || (active && !active.get())) return;
    untrack(() => {
      ask(q, edition, 0);
    });
  });
  return computed(() => {
    const a = answer.get();
    if (!a || a.query !== text.get().trim() || a.edition !== ctx.edition.get()) return [];
    return a.answer.kind === "suggestions" ? a.answer.items : [];
  });
}
