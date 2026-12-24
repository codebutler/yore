// What the hidden files of the home folder are links to. That is as private as
// they are, with one exception: `.games` may lead to a disk full of games, each
// in a folder of its own, and one of those may be given to the game in it. Pure.

/** Whether folders below `to`, where the hidden link `name` of the home folder
 *  leads, may be programs' own. In the home folder, or in or at a hidden folder,
 *  as settings are kept in, none is. */
export const mayHoldPrograms = (name: string, to: string, home: string): boolean =>
  name === ".games" && to !== home && !to.startsWith(`${home}/`) && !to.includes("/.");

/** Whether `dir` is such a folder below `place`: not `place` itself, and nothing
 *  hidden there. */
export const isBelow = (place: string, dir: string): boolean =>
  dir.startsWith(`${place}/`) && !dir.slice(place.length).includes("/.");
