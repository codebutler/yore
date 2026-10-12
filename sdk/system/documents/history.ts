// Shared document History panel hosting for editors with dockable panels.
// Build the panel lazily when its dock slot first opens, then register a host
// so the document menu's History command reveals that same panel.
export { buildDocumentHistoryPanel, setDocumentHistoryHost } from "./internal/document-history.ts";
