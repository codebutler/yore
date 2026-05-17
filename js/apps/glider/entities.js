// Hazard / pickup / vent definitions. Each entity stored on a room is a
// plain object with `kind` + position + per-kind state. Tick + collision
// behaviour is driven by the kind-specific helpers below.
//
// Coordinates are room-local pixels (top-left origin, 512x342 playfield).
// Hitboxes returned by *Hitbox() are AABBs the collision step intersects
// with the plane bbox.

// ── Vents ──────────────────────────────────────────────────────────

// Vent: { kind:'vent', x, y, w, strength?, side? } — usually y=floor with
// side='up' (or omitted). While the plane bbox overlaps the vent's column
// the step adds an upward (or sideways) acceleration; vent itself is
// harmless. Wall-mounted variants set side='left'/'right' to push the
// plane horizontally — useful for one-way passages.
export function ventHitbox(v) {
  if (v.side === 'left' || v.side === 'right') {
    return { x: v.x, y: v.y, w: 4, h: v.w };       // wall-mounted vent — w is column height
  }
  // Floor vent — column extends from the grille up through the room.
  return { x: v.x, y: 0, w: v.w, h: 1000 };
}

// ── AABB helper ────────────────────────────────────────────────────

export function rectsOverlap(a, b) {
  if (!a || !b) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x &&
         a.y < b.y + b.h && a.y + a.h > b.y;
}
