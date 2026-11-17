// Atlas — a road atlas of the continental US (sdk/gui toolkit). Lifecycle-
// only: each window shows one trip (a `.trip` document of the "Trips" kind,
// sdk/lib/documents.ts); the window itself (dock panels, toolbar commands,
// status bar) lives in view.ts and panels/, the canvas map engine (pan/zoom,
// tile streaming, pushpins) in map-canvas.ts, routing and the Find index in
// the routing worker (route-worker.ts), the binding between a trip and its
// window in trip-doc.ts.
//
// The base map (us.json/world.json, vendored) is always available offline;
// the optional "Atlas Data" / vintage TIGER editions and terrain/hydrography
// overlays are on-demand disc packages (issue #288) the Layers panel installs
// on first pick — see data-source.ts. Opening a trip never installs one.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { WindowDocument } from "../../sdk/gui/document.ts";
import type { ToolkitWindowManifest } from "../../sdk/system/windows/toolkit-context.ts";
import { kind } from "../../sdk/lib/documents.ts";
import { readBlob } from "../../sdk/system/files.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import { parseSchemeUrl } from "../../sdk/system/urls.ts";
import { buildAtlasView, type AtlasViewHandle } from "./view.ts";
import { currentEditions, getActiveEditionId } from "./data-source.ts";
import { loadTrip } from "./stops.ts";
import { parseAtlasLink } from "./links.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { decodeTrip, tripId } from "./trip-file.ts";
import { legacyItems, withLegacyItems } from "./trip-doc.ts";
import { DIRECTIONS_KIND } from "./share-out.ts";
import { createAtlasService, type AtlasScriptTarget } from "./script-service.ts";
import { shownRoute, type AtlasRoute } from "./wren.ts";
import { effect, untrack } from "../../sdk/std/signal.ts";
import { YoreError } from "../../sdk/std/errors.ts";

/** Where the pushpins lived before they belonged to trips. */
const LEGACY_PINS_PATH = "/Home/Documents/Atlas Pushpins.json";

const tripDefaults = () => ({
  settings: loadTrip({
    get: () => getAppValue("atlas", "trip"),
    set: (v) => setAppValue("atlas", "trip", v),
  }),
  edition: getActiveEditionId(),
});

export interface TripOpenDeps {
  mount(manifest: ToolkitWindowManifest): Promise<Window>;
  show(win: Window): void;
  /** The editions installed at their current version now. */
  installed(): Promise<ReadonlySet<string>>;
  build(win: Window, document: WindowDocument, installed: ReadonlySet<string>): AtlasViewHandle;
  /** A window was made for a document (its draft-with-a-file state). */
  opened?(win: Window, view: AtlasViewHandle, document: WindowDocument): void | Promise<void>;
}

/**
 * The Trips kind's onOpen: reads the trip first, so a trip this Atlas cannot
 * read (TripFormatError) throws before any window exists, then makes and
 * shows the window.
 */
export function tripOpener(deps: TripOpenDeps) {
  return async (e: { document: WindowDocument }): Promise<void> => {
    decodeTrip(e.document.value, tripDefaults());
    const installed = await deps.installed();
    let view: AtlasViewHandle | null = null;
    const win = await deps.mount({
      app: "atlas",
      title: "Atlas",
      document: e.document,
      width: 1040,
      height: 660,
      // Measured with every panel open and a route (Itinerary at its default
      // 250 px): 540 px tall keeps the map 206 px tall (≥ 200); 720 px wide
      // keeps the Itinerary table beside its strip map (narrower, the strip
      // map takes the whole panel). No panel draws under its tab strip here.
      minWidth: 720,
      minHeight: 540,
      setup: (w) => {
        view = deps.build(w, e.document, installed);
      },
    });
    deps.show(win);
    if (view) await deps.opened?.(win, view, e.document);
  };
}

export function create(context: AppFactoryContext) {
  const life = new AbortController();
  const trips = kind(
    context.program,
    // YoreLink… shares a trip live; invites open as atlas:join?….
    { type: "trip", label: "Trips", icon: "earth", content: "json", share: true, scheme: "atlas" },
    life.signal,
  );
  const views = new Map<Window, AtlasViewHandle>();
  let importChecked = false;
  /** Each window's view by its document, so a draft's own opened callback finds its view. */
  const viewsByDocument = new WeakMap<WindowDocument, AtlasViewHandle>();
  const debug = (...a: unknown[]): void => {
    if (storage.getBool("yore.atlas.tripDebug")) console.debug("[atlas-trip]", ...a);
  };
  let starting: Promise<void> | null = null;
  /** A start that failed is not kept: the next link or show() tries again. */
  const retryable = (p: Promise<void>): Promise<void> => {
    p.catch(() => {
      starting = null;
    });
    return p;
  };
  /** Starts the kind once (a link may arrive before show()): a window
   *  already open or a link means no stray draft. */
  function ensureStarted(): Promise<void> {
    return (starting ||= retryable(trips.start({ drafts: false })));
  }

  /** Pins and saved views from before trips, into the first new draft (once). */
  async function importLegacy(view: AtlasViewHandle, document: WindowDocument): Promise<void> {
    if (importChecked) return;
    if (!document.isDraft || document.shareState.role === "peer") return;
    importChecked = true;
    if (getAppValue("atlas", "legacyImported") === true) return;
    let pinsJson: unknown = null;
    try {
      pinsJson = JSON.parse(await (await readBlob(LEGACY_PINS_PATH)).text());
    } catch {
      /* no pushpins file */
    }
    const legacy = legacyItems(pinsJson, getAppValue("atlas", "views"), tripId);
    setAppValue("atlas", "legacyImported", true);
    if (!legacy.pins.length && !legacy.views.length) return;
    const trip = decodeTrip(document.value, tripDefaults());
    if (trip.pins.length || trip.views.length || !document.editable) return;
    // Only the pins, views and view are added; the binding applies them
    // as any incoming value (writing nothing itself).
    document.set(
      withLegacyItems(document.value, legacy, view.context.engine.currentView()),
      "Import Pushpins",
    );
  }

  // `Atlas.shownRoute`: the route of the trip window the user worked in
  // last (the lead), whichever app is active now; null with none.
  let lead: AtlasViewHandle | null = null;
  let published = "null";
  const publishRoute = (route: AtlasRoute | null): void => {
    const text = JSON.stringify(route);
    if (text === published) return;
    published = text;
    shownRoute.set(route);
  };
  const takeLead = (view: AtlasViewHandle | null): void => {
    lead = view;
    publishRoute(view ? untrack(() => view.shownRoute.get()) : null);
  };

  const open = tripOpener({
    mount: (m) => context.windows.mount(m),
    show: (w) => context.windows.show(w),
    installed: currentEditions,
    build: (win, document, installed) => {
      const view = buildAtlasView(win, { document, installed });
      views.set(win, view);
      viewsByDocument.set(document, view);
      // A stop still waiting on its lookup is written before the close saves.
      const release = context.windows.onBeforeClose(win, () => view.flush());
      const stopPublishing = effect(() => {
        const route = view.shownRoute.get();
        if (lead === view) publishRoute(route);
      });
      win.onActiveChange((active) => {
        if (active) takeLead(view);
      });
      if (!lead) takeLead(view);
      win.own(() => {
        release();
        stopPublishing();
        if (views.get(win) === view) views.delete(win);
        if (lead === view) {
          const front = context.windows.frontmost();
          takeLead((front && views.get(front)) || null);
        }
        view.onQuit();
      });
      return view;
    },
    opened: (_win, view, document) => importLegacy(view, document),
  });
  // A trip this Atlas cannot read throws before any window; the desktop's
  // file opener tells the user why.
  trips.onOpen(open);

  /** The trip window a script acts on: the frontmost, or a new one. */
  async function scriptTarget(): Promise<AtlasScriptTarget> {
    const front = (): AtlasViewHandle | undefined => {
      const win = context.windows.frontmost();
      return (win && views.get(win)) || [...views.values()].at(-1);
    };
    if (!front()) await instance.show();
    const view = front();
    if (!view) throw new YoreError("Could not open an Atlas window", "APP_NOT_RUNNING");
    return view.scriptTarget;
  }

  const instance = {
    // `import "atlas" for Atlas` (wren.ts): every call on the frontmost trip.
    wrenService: createAtlasService(scriptTarget),
    scriptTarget,
    async show() {
      if (!starting) {
        // A trip opened already (a double-clicked file): no draft as well.
        starting = retryable(
          trips.start(context.windows.windows().length ? { drafts: false } : {}),
        );
        await starting;
        return;
      }
      await starting;
      const front = context.windows.frontmost();
      if (front) context.windows.show(front);
      else await trips.create();
    },
    hide() {
      for (const w of context.windows.windows()) context.windows.hide(w);
    },
    // A trip window the user can see (not hidden, not minimized).
    isVisible: () => context.windows.windows().some((w) => w.isShowing() && !w.isMinimized()),
    openFile(entry: { path?: string }) {
      if (entry?.path) return trips.open(entry.path);
      return false;
    },
    openUrl(url: string | URL) {
      const raw = String(url);
      const parsed = parseSchemeUrl(raw);
      if (parsed?.rest.startsWith("join?")) return trips.join(raw);
      const link = parseAtlasLink(raw);
      if (!link) {
        debug("ignored link", raw);
        return false;
      }
      return (async () => {
        await ensureStarted();
        if (link.kind === "route") {
          // The seed belongs to the draft this create() makes: its own
          // opened callback gets that draft's view (never a peer, a file or
          // another link's window).
          let seeded = false;
          const made = await trips.create((e) => {
            const view = viewsByDocument.get(e.document);
            if (view?.seedRoute(link.stops)) seeded = true;
          });
          if (made && !seeded) console.warn("atlas: a link's route could not be shown");
          return made && seeded;
        }
        // Find: the frontmost trip, or a new one.
        const front = context.windows.frontmost();
        let target = front ? views.get(front) : undefined;
        if (target) context.windows.show(front!);
        else {
          await trips.create((e) => {
            target = viewsByDocument.get(e.document);
          });
        }
        if (!target) return false;
        target.context.findQuery.set(link.query);
        target.root.command("atlas.find")?.run();
        return true;
      })();
    },
    // Mail previews a Mail Directions… letter with Atlas's card (manifest
    // `mailKinds`); Mail asks before Atlas's window ever opens.
    async registerMailPreviews() {
      const [{ registerPreviewRenderer }, { renderDirectionsCard }] = await Promise.all([
        import("../../sdk/system/mail/previews.ts"),
        import("./mail-card.ts"),
      ]);
      registerPreviewRenderer(DIRECTIONS_KIND, renderDirectionsCard);
    },
    onQuit() {
      const all = [...views.values()];
      views.clear();
      // A stop edit still waiting on its lookup is written first, as a
      // window's close does.
      for (const v of all) v.flush();
      for (const v of all) v.onQuit();
      takeLead(null);
      life.abort();
    },
  };
  return instance;
}
