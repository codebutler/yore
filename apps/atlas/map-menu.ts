// The map's right-click menu and what dragging a stop flag or the route line
// does to the stop list. The engine (map-canvas.ts) reports the press and the
// drags; this turns them into stop-list edits through the AtlasContext, so
// the Directions panel, the plan and the map all follow.

import { Menu } from "../../sdk/gui/toolkit.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { alertDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { untrack } from "../../sdk/std/signal.ts";
import type { AtlasContext } from "./context.ts";
import type { MapPress } from "./map-canvas.ts";
import { parseRadiusMiles } from "./measure.ts";
import { pointLabel, rowIdAt, viaInsertIndex } from "./map-marks.ts";
import { describePlace } from "./nearest.ts";
import { formatCoords } from "./store.ts";

/** Wires the map's right-click menu and its flag and route drags. */
export function wireMapMenu(ctx: AtlasContext): void {
  const { engine, stops, directions } = ctx;

  const pointSource = (lon: number, lat: number) => ({
    kind: "point" as const,
    lon,
    lat,
    // The nearest town however far: a stop's name always says where it is.
    label: pointLabel(engine.nearestRoadAndTown(lon, lat, Infinity), lon, lat),
  });
  // A stop changed from the map: the Directions panel comes to the front,
  // and the route is planned once there are two places.
  const changed = (): void => {
    ctx.dock.show("directions");
    ctx.dock.activatePanel("directions");
    if (!untrack(() => directions.started.get())) directions.getDirections();
  };
  const rows = () => untrack(() => stops.stops.get());

  const routeFrom = (lon: number, lat: number): void => {
    const first = rows()[0];
    if (first) stops.setSource(first.id, pointSource(lon, lat));
    changed();
  };
  const routeTo = (lon: number, lat: number): void => {
    const last = rows().at(-1);
    if (last) stops.setSource(last.id, pointSource(lon, lat));
    changed();
  };
  const addStop = (lon: number, lat: number): void => {
    // add() with no index goes before the last stop; one "Add Stop".
    stops.add(undefined, pointSource(lon, lat));
    changed();
  };
  const dropPin = async (lon: number, lat: number): Promise<void> => {
    const place = engine.nearestRoadAndTown(lon, lat);
    const name = await promptDialog("Name the pushpin:", {
      title: "Drop Pushpin",
      defaultValue: place.town ?? place.road ?? "",
      okLabel: "Drop",
      parent: ctx.window,
    });
    if (name !== null) engine.addPin(lon, lat, name.trim());
  };

  const drawRadius = async (lon: number, lat: number): Promise<void> => {
    const text = await promptDialog("Radius in miles (0.1 to 3000):", {
      title: "Draw Radius",
      defaultValue: "50",
      okLabel: "Draw",
      parent: ctx.window,
    });
    if (text === null) return;
    const miles = parseRadiusMiles(text);
    if (miles === null) {
      await alertDialog("Enter a distance from 0.1 to 3000 miles.", {
        title: "Draw Radius",
        parent: ctx.window,
      });
      return;
    }
    engine.measureRadius(lon, lat, miles);
  };

  const addText = async (lon: number, lat: number): Promise<void> => {
    const text = await promptDialog("Text to put on the map:", {
      title: "Add Text",
      okLabel: "Add",
      parent: ctx.window,
    });
    // Empty or cancelled adds nothing; the engine trims and caps it (and
    // refuses it if the trip turned read-only while the prompt was up).
    if (text !== null) engine.annotateText(lon, lat, text);
  };

  const open = ({ x, y, lon, lat }: MapPress): void => {
    const header = describePlace(engine.nearestRoadAndTown(lon, lat)) || formatCoords(lon, lat);
    const { measuring, any } = engine.measureState();
    const notes = engine.annotationState();
    // A read-only trip (a peer before its host) offers nothing that edits it.
    const editable = untrack(() => ctx.trip.editable.get());
    const hit = editable ? engine.annotationAt(lon, lat) : null;
    const item = (label: string, icon: string, run: () => void) =>
      new Menu(label).icon(icon).onClick(run);
    const annotate = new Menu("Annotate")
      .icon("pen-square")
      .replaceItems([
        item("Line", "paint-line", () => {
          engine.annotateStart("line", lon, lat);
        }),
        item("Highlighter", "paint-brush", () => {
          engine.annotateStart("highlight", lon, lat);
        }),
        item("Text…", "text-box", () => void addText(lon, lat)),
        // Hidden by the menu when nothing follows it.
        new Menu().separator(),
        item("Delete This Annotation", "trash-filled", () => {
          if (hit) engine.removeAnnotation(hit);
        }).visible(hit !== null),
        item("Clear Annotations", "paint-eraser", () => {
          engine.clearAnnotations();
        }).visible(editable && notes.any),
      ])
      .visible(editable);
    const menu = new Menu().replaceItems([
      new Menu(header).header(),
      // What's Here? and Center Map Here are the only rows a read-only trip keeps.
      item("Route From Here", "flag", () => {
        routeFrom(lon, lat);
      }).visible(editable),
      item("Route To Here", "target", () => {
        routeTo(lon, lat);
      }).visible(editable),
      item("Add as Stop", "plus", () => {
        addStop(lon, lat);
      }).visible(editable),
      new Menu().separator(),
      item("Drop Pushpin…", "map-pin", () => void dropPin(lon, lat)).visible(editable),
      item("What's Here?", "info-box", () => {
        engine.showCallout({ lon, lat });
      }),
      item("Measure From Here", "pencil-ruler", () => {
        engine.measureStart(lon, lat);
      }).visible(editable),
      item("Draw Radius…", "circle", () => void drawRadius(lon, lat)).visible(editable),
      annotate,
      item("Finish Measuring", "check", () => engine.measureFinish()).visible(measuring),
      item("Finish Line", "check", () => {
        engine.annotateFinish();
      }).visible(notes.drawing),
      item("Clear Measurements", "close", () => {
        engine.measureClear();
      }).visible(editable && any),
      new Menu().separator(),
      item("Center Map Here", "gps", () => {
        engine.centerOn(lon, lat, 0);
      }),
    ]);
    openContextMenu(x, y, menu, environmentOf(ctx.window));
  };
  engine.onContextMenu(open);

  // A flag dropped somewhere new: that stop becomes the point.
  engine.onFlagDrag(({ marker, lon, lat }) => {
    const id = rowIdAt(rows(), marker.row);
    if (id) stops.setSource(id, pointSource(lon, lat));
  });
  // The route pulled off a stretch: a via stop there, before the stop that
  // ends the stretch.
  engine.onRouteDrag(({ step, markers, lon, lat }) => {
    const at = viaInsertIndex(rows(), markers, step);
    stops.add(at, pointSource(lon, lat));
  });
}
