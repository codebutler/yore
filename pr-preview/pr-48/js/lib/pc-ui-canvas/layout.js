// Layout pass — top-down. Each node is given a box; containers
// subdivide it and recurse. POC-grade: only enough flex/grid logic for
// the calc app (VStack with one "grow" child + leading fixed-height
// labels; Grid with N equal columns and per-cell span).

const LABEL_DISPLAY_H = 42;
const LABEL_H = 18;
const BUTTON_H = 36;

function intrinsicH(node) {
  if (node.type === "label" && node.props.variant === "display") return LABEL_DISPLAY_H;
  if (node.type === "label") return LABEL_H;
  if (node.type === "button") return BUTTON_H;
  return null; // unknown → caller treats as "grow"
}

export function layout(node, box) {
  node.x = box.x;
  node.y = box.y;
  node.w = box.w;
  node.h = box.h;

  switch (node.type) {
    case "vstack":
      return layoutVStack(node);
    case "hstack":
      return layoutHStack(node);
    case "grid":
      return layoutGrid(node);
  }
}

function layoutVStack(node) {
  const pad = node.props.padding || 0;
  const gap = node.props.gap || 0;
  const innerX = node.x + pad;
  const innerY = node.y + pad;
  const innerW = node.w - 2 * pad;
  const innerH = node.h - 2 * pad;

  const n = node.children.length;
  if (n === 0) return;

  // Two-pass: fixed-height children take their intrinsic height; the
  // remainder splits across "grow" children (anything intrinsicH
  // returns null for, i.e. containers).
  const intrinsic = node.children.map(intrinsicH);
  const fixedSum = intrinsic.reduce((a, h) => a + (h ?? 0), 0);
  const growCount = intrinsic.filter((h) => h === null).length;
  const gapSum = gap * (n - 1);
  const growH = growCount > 0 ? Math.max(0, (innerH - fixedSum - gapSum) / growCount) : 0;

  let y = innerY;
  for (let i = 0; i < n; i++) {
    const c = node.children[i];
    const h = intrinsic[i] ?? growH;
    layout(c, { x: innerX, y, w: innerW, h });
    y += h + gap;
  }
}

function layoutHStack(node) {
  const pad = node.props.padding || 0;
  const gap = node.props.gap || 0;
  const innerX = node.x + pad;
  const innerY = node.y + pad;
  const innerW = node.w - 2 * pad;
  const innerH = node.h - 2 * pad;

  const n = node.children.length;
  if (n === 0) return;
  const colW = (innerW - gap * (n - 1)) / n;
  let x = innerX;
  for (const c of node.children) {
    layout(c, { x, y: innerY, w: colW, h: innerH });
    x += colW + gap;
  }
}

function layoutGrid(node) {
  const cols = node.props.cols || 1;
  const gap = node.props.gap || 0;

  // Sequential placement with per-child span.
  const placements = [];
  let col = 0;
  let row = 0;
  for (const c of node.children) {
    const span = c.props.span || 1;
    if (col + span > cols) {
      col = 0;
      row++;
    }
    placements.push({ child: c, col, row, span });
    col += span;
    if (col >= cols) {
      col = 0;
      row++;
    }
  }
  const rows = Math.max(
    1,
    placements.reduce((r, p) => Math.max(r, p.row + 1), 0),
  );

  const colW = (node.w - gap * (cols - 1)) / cols;
  const rowH = (node.h - gap * (rows - 1)) / rows;

  for (const { child, col: c, row: r, span } of placements) {
    layout(child, {
      x: node.x + c * (colW + gap),
      y: node.y + r * (rowH + gap),
      w: colW * span + gap * (span - 1),
      h: rowH,
    });
  }
}
