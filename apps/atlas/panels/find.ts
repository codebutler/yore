// Atlas's Find panel: a search field over the index (cities, highways, pins,
// typed coordinates), one list with a header row per group, and Go To. The
// field keeps the focus while the arrows move the list's selection, like a
// combobox; Enter and double-click go to the place, so does the button.
// An address-shaped query is also sent to the routing worker
// (RouteClient.address, the shown edition); its Addresses group, or the dim
// row saying why there is none, joins the list when the answer lands; so do
// the streets suggested as one is typed (RouteClient.suggest,
// street-suggestions.ts), with or without a number or a town. While
// the history overlay shows, every query is also sent there for the former
// places (RouteClient.former): their group joins the list, after the
// highways, when the answer lands. While the Places disc is attached, every
// query also goes to its worker (PlacesClient.search): summits, lakes,
// parks, airports, campgrounds, rest areas, historic sites — or a whole
// category ("rest areas") — listed after the cities. With a route, the
// Along route choice narrows Cities, Places, Businesses and Former places to the route,
// in route order (find-model.ts alongResult; spec ruling 11).

import { must } from "../must.ts";
import {
  Box,
  Button,
  ListView,
  SearchField,
  Select,
  Text,
  type DockTree,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { computed, effect, signal, untrack } from "../../../sdk/std/signal.ts";
import type { AtlasContext } from "../context.ts";
import { addressNote, type AddressAnswer } from "../address-answer.ts";
import {
  ALONG_CHOICES,
  alongResult,
  countLine,
  findRows,
  findTotal,
  firstHit,
  goToTarget,
  moveSelection,
} from "../find-model.ts";
import { isSuperseded } from "../route-client.ts";
import { FIND_LIMIT, search, type FormerAnswer, type Hit } from "../search-index.ts";
import { looksLikeAddress } from "../tiger/address.ts";
import { alongRoute } from "../places/along-route.ts";
import { routeLine } from "../route-hit.ts";
import { lonLatOfWorld } from "../store.ts";
import type { PlacesClient } from "../places-source.ts";
import type { BusinessesClient } from "../businesses-source.ts";
import { streetSuggestions } from "./street-suggestions.ts";

const HINT =
  "Type a city, a highway, a place (a summit, an airport), a business, an address, or lat, lon.";

export function buildFindPanel(ctx: AtlasContext): Widget {
  const query = ctx.findQuery;
  const selected = signal<string | null>(null);

  const regional = signal<{ edition: string; query: string; answer: FormerAnswer | null } | null>(
    null,
  );
  effect(() => {
    const q = query.get().trim(),
      edition = ctx.edition.get();
    if (!q || ctx.index.get()?.regionalEdition !== edition) return;
    untrack(() => {
      ctx.routeClient
        .regionalStreets(edition, q, FIND_LIMIT)
        .then((a) => {
          if (!isSuperseded(a)) regional.set({ edition, query: q, answer: a });
        })
        .catch((err: unknown) => {
          console.warn("atlas: regional street search failed", err);
          regional.set({ edition, query: q, answer: null });
        });
    });
  });
  // The worker's former places for the query and places file it was asked
  // about; a stale one is not shown, and a failed one shows none.
  const former = signal<{ query: string; places: Blob; answer: FormerAnswer | null } | null>(null);
  effect(() => {
    const q = query.get().trim();
    const places = ctx.historyPlaces.get();
    if (!q || !places) return;
    untrack(() => {
      ctx.routeClient
        .former(q, FIND_LIMIT)
        .then((a) => {
          if (a === null || !isSuperseded(a)) former.set({ query: q, places, answer: a });
        })
        .catch((err: unknown) => {
          console.warn("atlas: former places lookup failed", err);
          former.set({ query: q, places, answer: null });
        });
    });
  });
  const formerAnswer = computed((): FormerAnswer | null => {
    const f = former.get();
    return f && f.query === query.get().trim() && f.places === ctx.historyPlaces.get()
      ? f.answer
      : null;
  });

  // Along route: the route's line on the page (Cities and Former places are
  // narrowed here; Places and Businesses narrow their groups in their workers).
  const alongChoice = signal("0");
  const line = computed(() => {
    const steps = ctx.plan.get()?.itinerary.steps ?? [];
    return routeLine(steps);
  });
  const route = computed(() => alongRoute(line.get()));
  const alongMiles = computed(() => (route.get() ? Number(alongChoice.get()) : 0));

  // The Places worker's answer for the query, filter and year it was asked
  // about; a stale one is not shown, and a failed one shows none.
  const placesAsk = computed(() => ({
    query: query.get().trim(),
    client: ctx.places.get(),
    miles: alongMiles.get(),
    year: ctx.historyYear.get(),
    route: route.get(),
  }));
  const placesFound = signal<{
    ask: ReturnType<typeof placesAsk.get>;
    answer: FormerAnswer | null;
  } | null>(null);
  effect(() => {
    const ask = placesAsk.get();
    const client: PlacesClient | null = ask.client;
    if (!ask.query || !client) return;
    untrack(() => {
      const v = ctx.engine.currentView();
      client
        .search({
          query: ask.query,
          limit: FIND_LIMIT,
          center: lonLatOfWorld(v.cx, v.cy),
          year: ask.year,
          alongMiles: ask.miles || null,
        })
        .then(
          (a) => {
            placesFound.set({ ask, answer: a });
          },
          (err: unknown) => {
            console.warn("atlas: the Places search failed", err);
            placesFound.set({ ask, answer: null });
          },
        );
    });
  });
  const placesAnswer = computed((): FormerAnswer | null => {
    const f = placesFound.get();
    return f && f.ask === placesAsk.get() ? f.answer : null;
  });

  // Use the displayed listing year for both map-centred and route searches.
  const bizAsk = computed(() => {
    const miles = alongMiles.get();
    return {
      query: query.get().trim(),
      client: ctx.businesses.get(),
      year: ctx.historyYear.get(),
      corridor: miles > 0 ? { line: line.get(), miles } : undefined,
    };
  });
  const bizFound = signal<{
    ask: ReturnType<typeof bizAsk.get>;
    answer: FormerAnswer | null;
  } | null>(null);
  effect(() => {
    const ask = bizAsk.get();
    const client: BusinessesClient | null = ask.client;
    if (ask.query.length < 2 || !client) return;
    untrack(() => {
      const v = ctx.engine.currentView();
      client
        .search({
          query: ask.query,
          limit: FIND_LIMIT,
          center: lonLatOfWorld(v.cx, v.cy),
          year: ask.year,
          corridor: ask.corridor,
        })
        .then(
          (a) => {
            if (ask !== bizAsk.get()) return;
            bizFound.set({ ask, answer: a });
          },
          (err: unknown) => {
            if (ask !== bizAsk.get()) return;
            console.warn("atlas: the Businesses search failed", err);
            bizFound.set({ ask, answer: null });
          },
        );
    });
  });
  const bizAnswer = computed((): FormerAnswer | null => {
    const f = bizFound.get();
    return f && f.ask === bizAsk.get() ? f.answer : null;
  });

  // null while the index has not arrived and there is something to look for.
  const result = computed(() => {
    const q = query.get().trim();
    const idx = ctx.index.get();
    if (!q) return { loading: false, found: null };
    if (!idx) return { loading: true, found: null };
    const street = regional.get();
    const edition = ctx.edition.get();
    const needsStreet = idx.regionalEdition === edition;
    if (needsStreet && (street?.edition !== edition || street.query !== q))
      return { loading: true, found: null };
    const streetAnswer = needsStreet ? street?.answer : null;
    const along = route.get();
    const miles = alongMiles.get();
    const places = placesAnswer.get();
    const biz = bizAnswer.get();
    if (along && miles > 0)
      return {
        loading: false,
        found: alongResult(
          search(idx, q, 1000, formerAnswer.get(), places, biz, streetAnswer),
          along,
          miles,
          FIND_LIMIT,
          places?.total ?? 0,
          biz?.total ?? 0,
        ),
      };
    return {
      loading: false,
      found: search(idx, q, FIND_LIMIT, formerAnswer.get(), places, biz, streetAnswer),
    };
  });
  // The worker's answer for the query and edition it was asked about; a
  // stale one (the query or the edition moved on) is not shown.
  // `answer` null: the lookup failed (the worker died or threw).
  const answer = signal<{ query: string; edition: string; answer: AddressAnswer | null } | null>(
    null,
  );
  effect(() => {
    const q = query.get().trim();
    const edition = ctx.edition.get();
    if (!looksLikeAddress(q, edition === "atlas-europe-2005")) return;
    untrack(() => {
      ctx.routeClient
        .address(edition, q)
        .then((a) => {
          if (!isSuperseded(a)) answer.set({ query: q, edition, answer: a });
        })
        .catch((err: unknown) => {
          console.warn("atlas: address lookup failed", err);
          answer.set({ query: q, edition, answer: null });
        });
    });
  });
  /** The answer for the query and edition on screen, if it has come. */
  const current = computed(() => {
    const a = answer.get();
    const q = query.get().trim();
    return a && a.query === q && a.edition === ctx.edition.get() ? a : null;
  });
  const address = computed((): AddressAnswer | null => current.get()?.answer ?? null);
  const addressFailed = computed(
    () => current.get() !== null && must(current.get(), "current.get()").answer === null,
  );
  const suggested = streetSuggestions(ctx, query, "find");
  const rows = computed(() => {
    const found = result.get().found;
    return found
      ? findRows(
          found,
          address.get(),
          suggested.get(),
          looksLikeAddress(query.get().trim(), ctx.edition.get() === "atlas-europe-2005"),
        )
      : [];
  });

  // A new list starts with its first hit chosen, so Enter always has a
  // target; a row the user chose for this query stays chosen when a late
  // answer (the Addresses group) adds rows.
  let userChose = false;
  effect(() => {
    query.get();
    userChose = false;
  });
  effect(() => {
    const r = rows.get();
    untrack(() => {
      const current = selected.get();
      if (userChose && r.some((x) => !x.header && x.id === current)) return;
      selected.set(firstHit(r));
    });
  });
  // The index may be missing because its first request failed.
  effect(() => {
    if (query.get().trim() && !ctx.index.get())
      untrack(() => {
        ctx.ensureIndex();
      });
  });

  const countText = computed(() => {
    const r = result.get();
    if (!query.get().trim()) return HINT;
    if (r.loading) return "Loading places…";
    const total = r.found ? findTotal(r.found, address.get(), suggested.get()) : 0;
    if (
      looksLikeAddress(query.get().trim(), ctx.edition.get() === "atlas-europe-2005") &&
      !suggested.get().length
    ) {
      if (addressFailed.get())
        return total ? countLine(total) : "The address could not be looked up.";
      if (!address.get()) return "Looking up the address…";
    }
    // The dim row may be cut short in a narrow panel; this line wraps.
    const note = address.get();
    if (total === 0 && note) return addressNote(note) ?? countLine(0);
    return countLine(total);
  });

  /** The one place Go To happens: the map goes there and shows the place's callout. */
  const goTo = (hit: Hit): void => {
    ctx.engine.goTo(hit);
    ctx.engine.showCallout(hit);
  };
  const run = (): void => {
    const hit = goToTarget(rows.get(), selected.get());
    if (hit) goTo(hit);
  };

  const field = new SearchField({
    placeholder: "City, highway, address or lat, lon",
    magnifier: false,
  })
    .bindValue(query)
    .onInput((v) => {
      query.set(v);
    })
    .onEnter(() => {
      run();
    })
    .onKeys((k) => {
      if (k.kind !== "down") return;
      const dir = k.key === "ArrowDown" ? 1 : k.key === "ArrowUp" ? -1 : 0;
      if (!dir) return;
      k.preventDefault();
      userChose = true;
      selected.set(
        moveSelection(
          rows.get(),
          untrack(() => selected.get()),
          dir,
        ),
      );
    });

  const list = new ListView<string>()
    .grow()
    .minH(0)
    .bordered(true)
    .bindRows(
      computed(() =>
        rows.get().map((r) => ({
          id: r.id,
          label: r.label,
          detail: r.detail || undefined,
          marks: r.marks,
          muted: r.header || r.dim === true,
        })),
      ),
    )
    .bindValue(selected)
    .onChange((id) => {
      const row = rows.get().find((r) => r.id === id);
      if (row?.header !== false) return;
      userChose = true;
      selected.set(row.id);
    })
    .onItemDoubleClick((id) => {
      const hit = rows.get().find((r) => r.id === id)?.hit;
      if (hit) goTo(hit);
    });

  const alongSelect = new Select(ALONG_CHOICES.map((c) => ({ ...c })))
    .ariaLabel("Along route")
    .bindValue(alongChoice)
    .onChange((v) => {
      alongChoice.set(v);
    })
    .bindVisible(computed(() => route.get() !== null));

  const goButton = new Button("Go To")
    .bindEnabled(computed(() => rows.get().some((r) => !r.header)))
    .onClick(() => {
      run();
    });

  // ⌘F and bringing the tab to the front put the caret in the field.
  const focusField = (): void => {
    setTimeout(() => field.focus(), 0);
  };
  field.own(
    effect(() => {
      if (ctx.findRequested.get() > 0) untrack(focusField);
    }),
  );
  let inFront = true; // built the first time it shows
  ctx.dock.onLayoutChange(() => {
    const now = findInFront(ctx);
    if (now && !inFront) focusField();
    inFront = now;
  });
  focusField();

  return new Box()
    .flexCol()
    .gap(6)
    .p(8)
    .grow()
    .minH(0)
    .children([
      field,
      alongSelect,
      new Text().opacity(0.7).size(13).bindText(countText),
      list,
      new Box().flexRow().justify("end").child(goButton),
    ]);
}

function findInFront(ctx: AtlasContext): boolean {
  const value = ctx.dock.value();
  if (value.hidden.includes("find")) return false;
  if (value.floating.some((f) => f.panel === "find")) return true;
  return activeIn(value.root, "find");
}

function activeIn(node: DockTree, panel: string): boolean {
  if (node.kind === "tabs") return node.active === panel;
  if (node.kind === "split") return node.children.some((c) => activeIn(c, panel));
  return false;
}
