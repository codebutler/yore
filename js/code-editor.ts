// Transitional compatibility export. CodeMirror now lives on the platform
// side of the retained renderer; legacy toolkit consumers keep this path only
// until their CodeEditor widgets are cut over.

export { createCodeEditor } from "../sdk/platform/code-editor-vendor.ts";
