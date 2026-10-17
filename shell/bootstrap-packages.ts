import {
  bindPackageFileStore,
  cacheFileStore,
} from "../sdk/system/packages/internal/file-store.ts";

// The browser host keeps "files" packages (Butler's models) in its Cache API,
// in WebLLM's own scopes. The native desktop binds no store: those packages
// show as unavailable there.
export const releasePackageFileStore = bindPackageFileStore(cacheFileStore());
