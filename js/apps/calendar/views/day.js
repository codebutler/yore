// Day view — same as week, single column. The shared timeline renderer
// in week.js keeps the layout and click handlers in one place.

import { renderTimeline } from './week.js';

export function render(host, opts) {
  renderTimeline(host, opts, 1);
}

export function unmount() {}
