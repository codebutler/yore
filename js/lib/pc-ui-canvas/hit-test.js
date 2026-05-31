// Point-in-rect hit test. Walks the laid-out tree depth-first and
// returns the topmost interactive box containing the point, or null.
//
// "Interactive" = a box that has an `onClick` prop. Matches CSS's
// notion that any element can take an event listener — there's no
// widget-type check ("is this a button?"). The pc-ui Button widget
// happens to install onClick; other widgets could too.

export function findHit(node, x, y) {
  if (!node) return null;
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
  if (typeof node.props?.onClick === "function") return node;
  return null;
}
