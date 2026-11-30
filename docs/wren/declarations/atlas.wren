// import "atlas" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record AtlasRouteOptions {
  objective as "quickest" or "shortest" or Null
  avoidTolls as Bool or Null
  avoidFerries as Bool or Null
  roundTrip as Bool or Null
}

// Atlas, from a script: find places, plan routes, keep pushpins, and follow
// the route Atlas is showing.
class Atlas {
  // The route the trip window you worked in last is showing, or null when it
  // shows none (or no Atlas window is open). Reading it never opens Atlas.
  static shownRoute as AtlasRoute or Null // read-only

  // Find matches on the shown map, best first within each group. Towns,
  // highways, former places, addresses, pushpins and coordinates are followed
  // by matches from the installed Places and Businesses discs. Modern points
  // of interest stay off year maps before 2021. A year map searches the
  // business listings in effect for its year. A modern map searches all
  // listing years.
  static find(query as String) as List(of AtlasPlace)

  // Plans a route through `stops`, each written as you would type it in a
  // Directions stop row ("Denver, CO", an address, a pushpin's label, "39.74,
  // -104.99"). The trip in the window is left as it is.
  static route(stops as List(of String)) as AtlasRoute

  // Plans a route through `stops`, each written as you would type it in a
  // Directions stop row ("Denver, CO", an address, a pushpin's label, "39.74,
  // -104.99"). The trip in the window is left as it is.
  static route(stops as List(of String), options as AtlasRouteOptions) as AtlasRoute

  // The trip's pushpins, in the order they were dropped.
  static pins() as List(of AtlasPin)

  // Drops a pushpin on the trip's map, as Drop Pushpin… does (one edit,
  // undoable in the window). A trip shared with you read-only refuses it with
  // `READ_ONLY: this trip is shared read-only`. The label is at most 1000
  // characters, the place a longitude and latitude on the globe, and a trip
  // holds at most 5000 pushpins (`INVALID_ARGUMENT` otherwise).
  static addPin(lon as Num, lat as Num, label as String) as AtlasPin

  // Removes the pushpin with `id` from the trip (one edit, undoable in the
  // window). An id the trip does not have aborts with `NOT_FOUND: <id>`; a
  // read-only trip with `READ_ONLY`.
  static removePin(id as String)

  // The edition on the trip's map: "base" for the built-in map, "atlas-data"
  // for Detailed, or a TIGER year's ("atlas-1992"). "none" when the map shows
  // no roads (a year with no installed edition).
  static edition() as String

  // Fires each time shownRoute changes, for as long as the program runs.
  static onShownRouteChange(fn as Fn(ShownRouteChangeEvent))
}

// A match from one of Atlas Find’s groups.
class AtlasPlace {
  // Its name as Find lists it ("Denver", "I-25", "42 Elm St").
  name as String

  // The dim line beside it: the state, population or kind of place.
  detail as String

  // Longitude, in degrees east.
  lon as Num

  // Latitude, in degrees north.
  lat as Num

  // Which of Find's groups it is in.
  kind as "city" or "street" or "highway" or "former" or "address" or "pin" or "coordinates" or "place" or "business"

  // The years a business was listed, oldest first. Empty for other matches.
  years as List(of Num)
}

// A planned route: its stops, totals and directions.
class AtlasRoute {
  // The stops, in order.
  stops as List(of String)

  // The edition whose roads it was planned on ("base" is the built-in map).
  edition as String

  // Its length in miles, to a tenth.
  miles as Num

  // Its driving time in minutes, rounded.
  minutes as Num

  // Whether some legs were planned on main roads only (a long trip on a TIGER
  // map).
  approximate as Bool

  // The directions, row by row.
  steps as List(of AtlasStep)
}

// A pushpin on the trip's map.
class AtlasPin {
  // Its id, which `removePin` takes.
  id as String

  // Its label.
  label as String

  // Longitude, in degrees east.
  lon as Num

  // Latitude, in degrees north.
  lat as Num
}

// One row of a route's directions.
class AtlasStep {
  // The instruction, as the Itinerary reads it aloud ("Turn left onto
  // Interstate 25").
  text as String

  // The compass heading it sets off on ("N", "SE"), or "" for a stop or a
  // state line.
  heading as String

  // Miles driven after this step until the next instruction, to a tenth (0
  // for a stop, a state line or the arrival).
  miles as Num

  // Miles from the start of the route to where this step is, to a tenth.
  totalMiles as Num

  // The local time the step starts ("8:00 AM", with the day when it changes:
  // "Tue 8:00 AM").
  clock as String
}

// What a change of Atlas.shownRoute carries.
class ShownRouteChangeEvent {
  // The new value.
  value as AtlasRoute or Null

  // The value before the change.
  previous as AtlasRoute or Null
}
