// Win95 Paint 28-color palette + the helper that stamps it into a
// container element. Shared between Paint and Whiteboard so both apps
// expose the same color swatches.
//
// Each entry is a [dark, light] pair so the palette renders as two
// stacked rows (dark on top, light below) — matches the visual ordering
// of the original Paint palette.

export const PALETTE = [
  ['#000000','#ffffff'],
  ['#808080','#c0c0c0'],
  ['#800000','#ff0000'],
  ['#808000','#ffff00'],
  ['#008000','#00ff00'],
  ['#008080','#00ffff'],
  ['#000080','#0000ff'],
  ['#800080','#ff00ff'],
  ['#808040','#ffff80'],
  ['#004040','#00ff80'],
  ['#0080ff','#80ffff'],
  ['#004080','#8080ff'],
  ['#8000ff','#ff0080'],
  ['#804000','#ff8040'],
];

// Build the palette swatches into `root`. Caller wires the click handler
// — left-click sets fg, right-click sets bg by convention. Each <button>
// carries its color in `data-color`.
export function buildPalette(root) {
  for (const [dark, light] of PALETTE) {
    for (const color of [dark, light]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.style.background = color;
      b.title = color;
      b.dataset.color = color;
      root.appendChild(b);
    }
  }
}
