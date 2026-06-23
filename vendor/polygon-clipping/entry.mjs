// Re-export surface for js/apps/burst/boolean.js. polygon-clipping does
// robust boolean ops on polygons: each input geometry is a Polygon (array of
// rings, ring = array of [x,y] pairs) or MultiPolygon; every op returns a
// MultiPolygon. Burst flattens its shapes (rects/ellipses/paths) to polygons,
// runs the op, and rebuilds a path from the result rings.
// Built into vendor/polygon-clipping/polygon-clipping.mjs by vendor/build.sh.

import polygonClipping from "polygon-clipping";

export const union = polygonClipping.union;
export const intersection = polygonClipping.intersection;
export const difference = polygonClipping.difference;
export const xor = polygonClipping.xor;
