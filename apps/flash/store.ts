// Test-facing exports for the renderer-private Flash catalog helpers. Runtime
// catalog fetching belongs to the retained FlashConsole realization.

export {
  buildSearchUrl,
  downloadUrl,
  parseNumFound,
  parseSearchResults,
  pickSwfFile,
  proxyBase,
  thumbUrl,
  type CatalogGame,
  type IaFile,
  type SearchPage,
} from "../../../sdk/platform/vendors/flash-catalog.ts";
