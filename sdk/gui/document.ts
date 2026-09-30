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
 * import "gui/form" for Form
 * class Jot is Form {
 *   Form_Load() {
 *     body.value = document.value
 *     document.onChange {|e|
 *       if (!e.local) body.value = e.value
 *     }
 *   }
 *   body_Change() { document.set(body.value, "Typing") }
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
} from "./internal/document.ts";
