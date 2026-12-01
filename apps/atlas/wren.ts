/**
 * Atlas, from a script: find places, plan routes, keep pushpins, and follow
 * the route Atlas is showing.
 *
 * Every call acts on the trip window you worked in last; with none open,
 * Atlas opens one first. A route planned here is the script's own: it uses
 * the window's map and roads, and leaves its trip alone. Pushpins are part
 * of the trip, so adding or removing one is an edit you can undo there. The
 * first call asks once whether scripts may control Atlas.
 *
 * @example
 * ```wren
 * import "atlas" for Atlas
 * var trip = Atlas.route(["Denver, CO", "Cheyenne, WY"])
 * System.print("%(trip.miles) mi, %(trip.steps.count) steps") //> 101 mi, 3 steps
 * ```
 *
 * @wren-service Atlas
 */

import { property, type BusProperty } from "../../sdk/system/bus.ts";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { YoreError } from "../../sdk/std/errors.ts";

/** A match from one of Atlas Find’s groups. */
export interface AtlasPlace {
  /** Its name as Find lists it ("Denver", "I-25", "42 Elm St"). */
  name: string;
  /** The dim line beside it: the state, population or kind of place. */
  detail: string;
  /** Longitude, in degrees east. */
  lon: number;
  /** Latitude, in degrees north. */
  lat: number;
  /** Which of Find's groups it is in. */
  kind:
    | "city"
    | "street"
    | "highway"
    | "former"
    | "address"
    | "pin"
    | "coordinates"
    | "place"
    | "business";
  /** The years a business was listed, oldest first. Empty for other matches. */
  years: number[];
}

/** One row of a route's directions. */
export interface AtlasStep {
  /** The instruction, as the Itinerary reads it aloud ("Turn left onto Interstate 25"). */
  text: string;
  /** The compass heading it sets off on ("N", "SE"), or "" for a stop or a state line. */
  heading: string;
  /** Miles driven after this step until the next instruction, to a tenth (0 for
   *  a stop, a state line or the arrival). */
  miles: number;
  /** Miles from the start of the route to where this step is, to a tenth. */
  totalMiles: number;
  /** The local time the step starts ("8:00 AM", with the day when it changes: "Tue 8:00 AM"). */
  clock: string;
}

/** A planned route: its stops, totals and directions. */
export interface AtlasRoute {
  /** The stops, in order. */
  stops: string[];
  /** The edition whose roads it was planned on ("base" is the built-in map). */
  edition: string;
  /** Its length in miles, to a tenth. */
  miles: number;
  /** Its driving time in minutes, rounded. */
  minutes: number;
  /** Whether some legs were planned on main roads only (a long trip on a TIGER map). */
  approximate: boolean;
  /** The directions, row by row. */
  steps: AtlasStep[];
}

/** How a route is planned; every field may be left out. */
export interface AtlasRouteOptions {
  /** The quickest route (the default) or the shortest. */
  objective?: "quickest" | "shortest";
  /** Keep off toll roads where the map says which they are. */
  avoidTolls?: boolean;
  /** Keep off ferries. */
  avoidFerries?: boolean;
  /** Come back to the first stop at the end. */
  roundTrip?: boolean;
}

/** A pushpin on the trip's map. */
export interface AtlasPin {
  /** Its id, which `removePin` takes. */
  id: string;
  /** Its label. */
  label: string;
  /** Longitude, in degrees east. */
  lon: number;
  /** Latitude, in degrees north. */
  lat: number;
}

/** The functions the Atlas instance publishes (its `wrenService`): these
 *  very exports' types, which script-service.ts's `satisfies` holds it to. */
interface AtlasService {
  find: typeof find;
  route: typeof route;
  pins: typeof pins;
  addPin: typeof addPin;
  removePin: typeof removePin;
  edition: typeof edition;
}

/** The running Atlas's service: these exports forward to it. (The registry
 *  types an instance's `wrenService` as an object; the generator checked it
 *  against these exports.) */
async function atlas(): Promise<AtlasService> {
  const service = (await loadAppModule("atlas")).wrenService as AtlasService | undefined;
  if (!service) throw new YoreError("Atlas publishes no Wren service", "UNKNOWN_APP");
  return service;
}

/**
 * Find matches on the shown map, best first within each group. Towns,
 * highways, former places, addresses, pushpins and coordinates are followed
 * by matches from the installed Places and Businesses discs. Modern points
 * of interest stay off year maps before 2021. A year map searches the
 * business listings in effect for its year. A modern map searches all
 * listing years.
 *
 * @example
 * ```wren
 * import "atlas" for Atlas
 * var denver = Atlas.find("Denver")[0]
 * System.print("%(denver.name) (%(denver.kind))") //> Denver (city)
 * var restArea = Atlas.find("rest areas").where {|hit| hit.kind == "place" }.toList[0]
 * System.print(restArea.kind) //> place
 * var restaurant = Atlas.find("restaurants").where {|hit| hit.kind == "business" }.toList[0]
 * System.print(restaurant.years.join(", ")) //> 1995, 1998
 * ```
 */
export async function find(query: string, signal?: AbortSignal): Promise<AtlasPlace[]> {
  return (await atlas()).find(query, signal);
}

/**
 * Plans a route through `stops`, each written as you would type it in a
 * Directions stop row ("Denver, CO", an address, a pushpin's label,
 * "39.74, -104.99"). The trip in the window is left as it is.
 *
 * A stop that names no one place aborts with `NOT_FOUND: <stop>`, and a leg
 * with no road between its ends with `NO_ROUTE: No route between B and C`.
 * On a map with no roads (`edition()` is "none") it aborts with
 * `NO_ROUTE: the map shows no roads to plan on`. A route takes at most 200 stops of at most 1000 characters each
 * (`INVALID_ARGUMENT`). When the program ends, its plan is dropped.
 *
 * @example
 * ```wren
 * import "atlas" for Atlas
 * var trip = Atlas.route(["Denver, CO", "Cheyenne, WY"], {"objective": "shortest"})
 * System.print(trip.steps[0].text) //> Depart Denver
 * System.print(trip.minutes) //> 95
 * ```
 */
export async function route(
  stops: readonly string[],
  options?: AtlasRouteOptions,
  signal?: AbortSignal,
): Promise<AtlasRoute> {
  return (await atlas()).route(stops, options, signal);
}

/**
 * The trip's pushpins, in the order they were dropped.
 *
 * @example
 * ```wren
 * import "atlas" for Atlas
 * System.print(Atlas.pins().count) //> 1
 * ```
 */
export async function pins(): Promise<AtlasPin[]> {
  return (await atlas()).pins();
}

/**
 * Drops a pushpin on the trip's map, as Drop Pushpin… does (one edit,
 * undoable in the window). A trip shared with you read-only refuses it
 * with `READ_ONLY: this trip is shared read-only`. The label is at most 1000
 * characters, the place a longitude and latitude on the globe, and a trip
 * holds at most 5000 pushpins (`INVALID_ARGUMENT` otherwise).
 *
 * @example
 * ```wren
 * import "atlas" for Atlas
 * var pin = Atlas.addPin(-104.99, 39.74, "Union Station")
 * System.print(pin.label) //> Union Station
 * ```
 */
export async function addPin(lon: number, lat: number, label: string): Promise<AtlasPin> {
  return (await atlas()).addPin(lon, lat, label);
}

/**
 * Removes the pushpin with `id` from the trip (one edit, undoable in the
 * window). An id the trip does not have aborts with `NOT_FOUND: <id>`; a
 * read-only trip with `READ_ONLY`.
 *
 * @example
 * ```wren
 * import "atlas" for Atlas
 * Atlas.removePin(Atlas.pins()[0].id)
 * System.print(Atlas.pins().count) //> 0
 * ```
 */
export async function removePin(id: string): Promise<void> {
  return (await atlas()).removePin(id);
}

/**
 * The edition on the trip's map: "base" for the built-in map, "atlas-data"
 * for Detailed, or a TIGER year's ("atlas-1992"). "none" when the map shows
 * no roads (a year with no installed edition).
 *
 * @example
 * ```wren
 * import "atlas" for Atlas
 * System.print(Atlas.edition()) //> base
 * ```
 */
export async function edition(): Promise<string> {
  return (await atlas()).edition();
}

/**
 * The route the trip window you worked in last is showing, or null when it
 * shows none (or no Atlas window is open). Reading it never opens Atlas.
 *
 * @example
 * ```wren
 * import "atlas" for Atlas
 * var shown = Atlas.shownRoute
 * System.print(shown == null ? "no route" : shown.stops.join(" to ")) //> Denver to Cheyenne
 * Atlas.onShownRouteChange {|e| System.print(e.value == null ? "cleared" : e.value.miles) }
 * ```
 */
export const shownRoute: BusProperty<AtlasRoute | null> = property<AtlasRoute | null>(
  "yore.atlas.route",
  null,
);
