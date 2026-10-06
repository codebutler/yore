// document-layout.ts — document tabs in a grid of groups that split, move
// between windows and tear off (`DocumentLayout`). Wrench's documents,
// Terminal's sessions and Surf's pages are its consumers.
//
// A public module that is not a Wren service (like dialog/custom.ts): its
// contract is TypeScript-shaped — app-owned records carrying signals, a pane
// factory that returns a widget, an async window host — and a Wren program
// keeps `gui/tools`' `DocumentTabs` until a Wren-shaped form of the grid is
// designed. TypeScript apps import it from here.

export {
  DocumentLayout,
  type DocumentAdoptRequest,
  type DocumentLayoutGroup,
  type DocumentLayoutOptions,
  type DocumentWindowHost,
  type DocumentWindowRequest,
} from "./internal/widgets/document-layout.ts";
export type { DocumentLayoutTab } from "./internal/widgets/document-tab-row.ts";
export type {
  DocDirection,
  DocDropTarget,
  DocSide,
  DocumentLayoutValue,
} from "./internal/document-layout-model.ts";
