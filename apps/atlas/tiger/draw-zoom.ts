// draw-zoom.ts — the zoom each TIGER draw class first appears at:
// interstates nationwide, local streets once you are in a town. The legacy
// build's tippecanoe filter and the street store's drawing read the same
// table, so the two formats show a class from the same zoom. Landmarks
// (RT7 points) show from PLACE_MINZOOM. Headless: no DOM, no node: imports.

/** Draw class → its first zoom. Key order is P, S, A, L, O (the tippecanoe filter's order). */
export const ROAD_MINZOOM = { P: 4, S: 6, A: 8, L: 10, O: 11 } as const;

/** The zoom landmarks first appear at. */
export const PLACE_MINZOOM = 7;
