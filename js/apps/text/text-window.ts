// text-window.ts — the tiny DOM residue of Text's lifecycle. The port moved
// nearly everything Text used raw DOM for into toolkit widgets (the editor,
// preview split, statusbar chip all live in view.ts) and opaque yore-window
// handles (index.ts drives geometry/title/dataset through `any`-typed wins,
// never naming a DOM type). All that's left that genuinely needed `window`
// was the pagehide flush, which now rides `sdk/platform/dom.ts`'s
// `onPageHide` seam — so this file itself is DOM-free (nodom-checked, same
// as every other Text module) and just re-exports the seam under its
// historical name for its one caller (index.ts).

export { onPageHide as bindPageHide } from "../../../sdk/platform/dom.ts";
