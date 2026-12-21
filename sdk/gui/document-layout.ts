// document-layout.ts — document tabs in a grid of groups that split, move
// between windows and tear off (`DocumentLayout`). Wrench's documents,
// Terminal's sessions and Surf's pages are its consumers.
//
// Wren reaches the same class through `gui/tools` (sdk/gui/tools.ts). This
// module is the TypeScript import, with the parts a script cannot have: the
// window host behind tear-off and its request types.

export {
  DocumentLayout,
  type DocumentAdoptRequest,
  type DocumentLayoutGroup,
  type DocumentLayoutOptions,
  type DocumentPlacement,
  type DocumentTabMenuRequest,
  type DocumentTearOffRequest,
  type DocumentTearOffRestore,
  type DocumentWindowRect,
} from "./internal/widgets/document-layout.ts";
export type { DocumentLayoutTab } from "./internal/widgets/document-tab-row.ts";
export type {
  DocDirection,
  DocDropTarget,
  DocSide,
  DocumentLayoutValue,
  DocumentTabPosition,
} from "./internal/document-layout-model.ts";
