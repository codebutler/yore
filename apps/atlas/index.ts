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

import { must } from "./must.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { WindowDocument } from "../../sdk/gui/document.ts";
import type { ToolkitWindowManifest } from "../../sdk/system/windows/toolkit-context.ts";
import { kind } from "../../sdk/lib/documents.ts";
import { confirmJoin } from "../../sdk/net/yorelink/accept.ts";
import { parseJoinParams } from "../../sdk/net/yorelink/invite.ts";
import { readBlob, folder, watch, isEjectable } from "../../sdk/system/files.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import { parseSchemeUrl } from "../../sdk/system/urls.ts";
import { buildAtlasView, type AtlasViewHandle } from "./view.ts";
import {
  japanHistoryStatus,
  JAPAN_BOUNDARIES,
  JAPAN_VOLUME,
  CSHAPES_VOLUME,
  OVERLAY_SOURCES,
  ROAD_SOURCES,
  discMeta,
  getMapChoice,
} from "./data-source.ts";
import { createDiscStatuses } from "./disc-status.ts";
import { ensureDisc, packages } from "../../sdk/system/packages.ts";
import { loadTrip } from "./stops.ts";
import { parseAtlasLink } from "./links.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { decodeTrip, tripId } from "./trip-file.ts";
import { legacyItems, TRIP_KIND, withLegacyItems } from "./trip-doc.ts";
import { DIRECTIONS_KIND } from "./letter-kind.ts";
import {
  createAtlasService,
  createShownRouteLead,
  type AtlasScriptTarget,
} from "./script-service.ts";
import { shownRoute } from "./wren.ts";
import { signal } from "../../sdk/std/signal.ts";
import { YoreError } from "../../sdk/std/errors.ts";

/** Where the pushpins lived before they belonged to trips. */
const legacyPinsPath = () => `${folder("documents")}/Atlas Pushpins.json`;

const tripDefaults = () => ({
  settings: loadTrip({
    get: () => getAppValue("atlas", "trip"),
    set: (v) => {
      setAppValue("atlas", "trip", v);
    },
  }),
  map: getMapChoice(),
});

export interface TripOpenDeps {
  mount(manifest: ToolkitWindowManifest): Promise<Window>;
  show(win: Window): void;
  /** Settles once the disc catalog has been read (or could not be), so a
   *  window's trip never writes before it knows what is published. */
  ready(): Promise<void>;
  build(win: Window, document: WindowDocument): AtlasViewHandle;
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
    await deps.ready();
    // Filled by setup, which runs inside mount.
    const built: { view: AtlasViewHandle | null } = { view: null };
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
        built.view = deps.build(w, e.document);
      },
    });
    deps.show(win);
    if (built.view) await deps.opened?.(win, built.view, e.document);
  };
}

export function create(context: AppFactoryContext) {
  const life = new AbortController();
  const trips = kind(context.program, TRIP_KIND, life.signal);
  const views = new Map<Window, AtlasViewHandle>();
  // This Atlas's view of the disc catalog, shared by every window: Layers,
  // the map, the trip binding, Directions and the status line.
  const discs = createDiscStatuses({
    ids: [...ROAD_SOURCES.map((s) => s.id), ...OVERLAY_SOURCES.map((s) => s.id), "atlas-cshapes"],
    list: async () => {
      const catalog = await packages();
      return [...catalog, await japanHistoryStatus(catalog.find((p) => p.id === JAPAN_BOUNDARIES))];
    },
    meta: discMeta,
    log: storage.getBool("yore.atlas.discDebug")
      ? (...a) => {
          console.debug("[atlas-discs]", ...a);
        }
      : undefined,
  });
  const politicalRoots = [CSHAPES_VOLUME, `/Discs${CSHAPES_VOLUME}`];
  const mountedPoliticalVolume = () => politicalRoots.find((root) => isEjectable(root)) ?? null;
  const politicalVolume = signal(mountedPoliticalVolume());
  for (const root of politicalRoots) {
    watch(
      root,
      ({ kind }) => {
        if (kind === "mount" || kind === "unmount") politicalVolume.set(mountedPoliticalVolume());
      },
      { signal: life.signal },
    );
  }
  // Mounted volumes are session-local. Reinsert an installed, current Setup disc
  // on launch so an existing installation also serves the next desktop session.
  void discs.loaded
    .then(async () => {
      if (!life.signal.aborted && !politicalVolume.get() && discs.current("atlas-cshapes"))
        await ensureDisc("atlas-cshapes");
    })
    .catch((err: unknown) => {
      console.warn("Atlas could not mount CShapes", err);
    });
  watch(
    JAPAN_VOLUME,
    ({ kind }) => {
      if (kind !== "mount" && kind !== "unmount") return;
      void discs.refresh();
      for (const { context: ctx } of views.values()) {
        const choice = ctx.mapChoice.get();
        if (choice.region === "world")
          void ctx.engine.showChoice(choice, { install: false, reload: true });
      }
    },
    { signal: life.signal },
  );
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
      pinsJson = JSON.parse(await (await readBlob(legacyPinsPath())).text());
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

  // `Atlas.shownRoute`: the route of the trip window worked in last.
  const routeLead = createShownRouteLead<AtlasViewHandle>(
    (route) => {
      shownRoute.set(route);
    },
    (view) => view.shownRoute,
  );

  const open = tripOpener({
    mount: (m) => context.windows.mount(m),
    show: (w) => {
      context.windows.show(w);
    },
    ready: () => discs.whenLoaded(),
    build: (win, document) => {
      const view = buildAtlasView(win, { document, discs, politicalVolume });
      views.set(win, view);
      viewsByDocument.set(document, view);
      // A stop still waiting on its lookup is written before the close saves.
      const release = context.windows.onBeforeClose(win, () => {
        view.flush();
      });
      const stopPublishing = routeLead.built(view);
      win.onActiveChange((active) => {
        if (active) routeLead.activated(view);
      });
      win.own(() => {
        release();
        stopPublishing();
        if (views.get(win) === view) views.delete(win);
        // The closing window is out of `views`: the frontmost trip left, or
        // the newest.
        const front = context.windows.frontmost();
        const next = (front && views.get(front)) || [...views.values()].at(-1);
        routeLead.closed(view, next ?? null);
        view.onQuit();
      });
      return view;
    },
    opened: (_win, view, document) => importLegacy(view, document),
  });
  // A trip this Atlas cannot read throws before any window; the desktop's
  // file opener tells the user why.
  trips.onOpen(open);

  /** The trip window a script acts on: the one worked in last (the same
   *  lead `Atlas.shownRoute` follows), or a new one. */
  async function scriptTarget(): Promise<AtlasScriptTarget> {
    if (!routeLead.lead()) await instance.show();
    const view = routeLead.lead();
    if (!view) throw new YoreError("Could not open an Atlas window", "APP_NOT_RUNNING");
    return view.scriptTarget;
  }

  const instance = {
    // `import "atlas" for Atlas` (wren.ts): every call on the lead trip window.
    wrenService: createAtlasService(scriptTarget),
    scriptTarget,
    /** The frontmost trip window's view (else the one worked in last), as
     *  toolkitApp's `active()` gave before trips: what the bench and agent
     *  checks drive (scripts/atlas/bench-atlas.mjs). */
    active(): AtlasViewHandle | null {
      const front = context.windows.frontmost();
      return (front && views.get(front)) || routeLead.lead() || null;
    },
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
      if (entry.path) return trips.open(entry.path);
      return false;
    },
    openUrl(url: string | URL) {
      const raw = String(url);
      const parsed = parseSchemeUrl(raw);
      if (parsed?.rest.startsWith("join?") && parseJoinParams(new URL(raw)))
        return confirmJoin("Atlas").then((join) => (join ? trips.join(raw) : false));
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
          const seed = { shown: false };
          const made = await trips.create((e) => {
            const view = viewsByDocument.get(e.document);
            if (view?.seedRoute(link.stops)) seed.shown = true;
          });
          if (made && !seed.shown) console.warn("atlas: a link's route could not be shown");
          return made && seed.shown;
        }
        // Find: the frontmost trip, or a new one.
        const front = context.windows.frontmost();
        let target = front ? views.get(front) : undefined;
        if (target) context.windows.show(must(front, "front"));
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
      routeLead.quit();
      life.abort();
    },
  };
  return instance;
}
