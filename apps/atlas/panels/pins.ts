// Atlas's Pins panel: the pushpins and the saved views, each a list. Click a
// pin to go there (its callout opens), F2 renames it, Delete removes it; a
// saved view is gone to the same way. The panel's ⋯ menu saves the view now
// on screen and clears the pushpins. Pushpins are the engine's and saved
// views are views.ts's; both belong to the trip.

import { Box, ListView, Menu, Text, type Widget } from "../../../sdk/gui/toolkit.ts";
import { computed, signal, untrack } from "../../../sdk/std/signal.ts";
import { confirmDialog, promptDialog } from "../../../sdk/system/dialog.ts";
import type { AtlasContext } from "../context.ts";
import { describePlace } from "../nearest.ts";
import { formatCoords } from "../store.ts";

/** The panel's ⋯ menu. */
export function pinsMenu(ctx: AtlasContext): Menu {
  return new Menu().replaceItems([
    // A read-only trip (a peer before its host) keeps its pins and views.
    new Menu("Save Current View…")
      .bindEnabled(ctx.trip.editable)
      .onClick(() => void saveCurrentView(ctx)),
    new Menu("Clear Pushpins")
      .bindEnabled(computed(() => ctx.trip.editable.get() && ctx.pins.get().length > 0))
      .onClick(() => void clearPushpins(ctx)),
  ]);
}

async function saveCurrentView(ctx: AtlasContext): Promise<void> {
  const name = await promptDialog("Name this view:", {
    title: "Save Current View",
    defaultValue: "",
    okLabel: "Save",
    parent: ctx.window,
  });
  if (name === null || !untrack(() => ctx.trip.editable.get())) return;
  ctx.views.save(name, ctx.engine.currentView());
}

async function clearPushpins(ctx: AtlasContext): Promise<void> {
  const n = untrack(() => ctx.pins.get().length);
  if (!n) return;
  const ok = await confirmDialog(
    `Remove ${n === 1 ? "the pushpin" : `all ${String(n)} pushpins`}?`,
    {
      title: "Clear Pushpins",
      okLabel: "Clear",
      parent: ctx.window,
    },
  );
  if (ok && untrack(() => ctx.trip.editable.get())) ctx.engine.clearPins();
}

export function buildPinsPanel(ctx: AtlasContext): Widget {
  const pinPick = signal<string | null>(null);
  const can = (): boolean => untrack(() => ctx.trip.editable.get());
  const viewPick = signal<string | null>(null);

  const pinRows = computed(() =>
    ctx.pins.get().map((p) => ({
      id: p.id,
      label: p.label || "Pushpin",
      // The nearest town, or the point itself where none is near (the
      // nearest lookup is empty until the built-in map has loaded).
      detail:
        describePlace(ctx.engine.nearestRoadAndTown(p.lon, p.lat, Infinity)) ||
        formatCoords(p.lon, p.lat),
    })),
  );
  const viewRows = computed(() => ctx.views.views.get().map((v) => ({ id: v.id, label: v.name })));

  const pinById = (id: string) => untrack(() => ctx.pins.get()).find((p) => p.id === id);
  const goToPin = (id: string): void => {
    const p = pinById(id);
    if (!p) return;
    ctx.engine.goTo(p);
    ctx.engine.showCallout({
      id: `pin:${p.id}`,
      label: p.label || "Pushpin",
      detail: "Pushpin",
      marks: [],
      lon: p.lon,
      lat: p.lat,
    });
  };
  const renamePin = async (id: string): Promise<void> => {
    const p = pinById(id);
    if (!p) return;
    const name = await promptDialog("Rename the pushpin:", {
      title: "Rename Pushpin",
      defaultValue: p.label,
      okLabel: "Rename",
      parent: ctx.window,
    });
    if (name !== null) ctx.engine.renamePin(id, name.trim());
  };
  const renameView = async (id: string): Promise<void> => {
    const v = ctx.views.get(id);
    if (!v) return;
    const name = await promptDialog("Rename the view:", {
      title: "Rename View",
      defaultValue: v.name,
      okLabel: "Rename",
      parent: ctx.window,
    });
    if (name !== null && can()) ctx.views.rename(id, name);
  };
  const goToView = (id: string): void => {
    const v = ctx.views.get(id);
    if (v) ctx.engine.restoreView(v);
  };

  /** F2 renames and Delete (not Backspace) removes the chosen row of a list. */
  const keys =
    (pick: () => string | null, rename: (id: string) => void, remove: (id: string) => void) =>
    (k: { kind: string; key: string }) => {
      if (k.kind !== "down") return undefined;
      const id = pick();
      // Read only: F2 and Delete do nothing.
      if (!id || !can()) return undefined;
      if (k.key === "F2") {
        rename(id);
        return { type: "consume" as const };
      }
      if (k.key === "Delete") {
        remove(id);
        return { type: "consume" as const };
      }
      return undefined;
    };

  const pinList = new ListView<string>()
    .bordered(true)
    .grow()
    .minH(60)
    .bindRows(pinRows)
    .bindValue(pinPick)
    .onChange((id) => {
      if (typeof id !== "string") return;
      pinPick.set(id);
      goToPin(id);
    })
    .onKeyStroke(
      keys(
        () => pinPick.get(),
        (id) => void renamePin(id),
        (id) => {
          ctx.engine.removePin(id);
          pinPick.set(null);
        },
      ),
    );
  const viewList = new ListView<string>()
    .bordered(true)
    .grow()
    .minH(60)
    .bindRows(viewRows)
    .bindValue(viewPick)
    .onChange((id) => {
      if (typeof id !== "string") return;
      viewPick.set(id);
      goToView(id);
    })
    .onKeyStroke(
      keys(
        () => viewPick.get(),
        (id) => void renameView(id),
        (id) => {
          ctx.views.remove(id);
          viewPick.set(null);
        },
      ),
    );

  const empty = (text: string, shown: () => boolean) =>
    new Text(text).opacity(0.7).size(13).bindVisible(computed(shown));

  // Scrolls when its slot is shorter than the two lists' floors, rather
  // than drawing under the tab strip.
  return new Box()
    .flexCol()
    .gap(6)
    .p(8)
    .grow()
    .minH(0)
    .scrollY()
    .children([
      new Text("Pushpins").style("section"),
      empty("No pushpins. Right-click the map ▸ Drop Pushpin.", () => ctx.pins.get().length === 0),
      pinList,
      new Text("Views").style("section"),
      empty("No saved views. ⋯ ▸ Save Current View.", () => ctx.views.views.get().length === 0),
      viewList,
    ]);
}
