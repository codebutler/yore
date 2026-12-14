// document.ts — the document a window shows (G7), a Wren module of its own
// ("gui/document"). A document form's window has one (`window.document`, a
// form's `this.document`); the embedder that opened the window made it
// (internal/document.ts).

/**
 * The document a window shows: its file, and its content as one value.
 *
 * A made app's document form (Project Properties ▸ App ▸ Document) opens
 * one window per file, and the form's `document` is that file. Its `value`
 * is the content — text, or a Map/List for a JSON document — `set` replaces
 * it as one Undo step and saves it, and `onChange` reports content that
 * came from elsewhere (Undo, a restored version, a collaborator).
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Window
 * class Jot is Window {
 *   // The file's content as the window opens, and content from elsewhere.
 *   showFile() {
 *     System.print(document.value)
 *     document.onChange {|e|
 *       if (!e.local) System.print(e.value)
 *     }
 *   }
 *   // An edit: one Undo step, then saved.
 *   typed(text) { document.set(text, "Typing") }
 * }
 * System.print(Jot is Class) //> true
 * ```
 *
 * @wren-service
 */
export {
  WindowDocument,
  type DocumentChange,
  type DocumentPathChange,
  type DocumentShare,
} from "./internal/document.ts";
