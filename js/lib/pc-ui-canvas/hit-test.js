// Point-in-rect hit test. Walks the laid-out tree depth-first and
// returns the topmost interactive (currently: button) node containing
// the point, or null.

export function findHit(node, x, y) {
  if (node.x == null) {
    // Root (no layout); recurse into children.
    for (const c of node.children) {
      const hit = findHit(c, x, y);
      if (hit) return hit;
    }
    return null;
  }
  if (x < node.x || x >= node.x + node.w || y < node.y || y >= node.y + node.h) return null;
  for (const c of node.children) {
    const hit = findHit(c, x, y);
    if (hit) return hit;
  }
  if (node.type === "button") return node;
  return null;
}
