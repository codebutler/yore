// image-diff.ts — reviewing a picture against the one it should match:
// `ImageDiffView` shows the two side by side with their difference, the
// changed pixels over the old picture, an onion skin, a swipe and a pixel
// zoom, and asks the program to Accept or Reject. Wrench's Tests panel
// reviews failed picture snapshots with it. Like document-history.ts this
// module is not a Wren service and toolkit.ts does not export it: the view
// reviews pictures a TypeScript host already holds as pixels, so it is
// neither a Wren class nor a Wrench Toolbox control.

export { ImageDiffView } from "./internal/widgets/image-diff-view.ts";
export {
  ZOOM_STEPS,
  changedRegions,
  pixelAt,
  sizeMismatch,
  type DiffImage,
  type ImageDiffMode,
  type ImageDiffValue,
  type Region,
} from "./internal/image-diff-model.ts";
