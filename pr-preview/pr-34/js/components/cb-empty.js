// <cb-empty> — empty-state placeholder primitive.
//
//   <cb-empty>No messages.</cb-empty>
//
// Light-DOM custom element. Styling (italic dim text, centered) lives
// in css/cb-empty.css. Positioning is the parent's responsibility —
// apps that want an overlay (centered over a sibling) wrap cb-empty in
// a position:absolute container; inline uses just drop it in flow.

class CbEmpty extends HTMLElement {}
customElements.define("cb-empty", CbEmpty);
