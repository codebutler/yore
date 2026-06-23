// Re-export surface for js/components/virtual-list.js. The framework-
// agnostic core drives a scroll-synced window of visible rows; we render
// the DOM ourselves. Bundled (deps inlined) into
// vendor/tanstack-virtual/tanstack-virtual.mjs by vendor/build.sh.

export {
  Virtualizer,
  elementScroll,
  observeElementRect,
  observeElementOffset,
} from "@tanstack/virtual-core";
