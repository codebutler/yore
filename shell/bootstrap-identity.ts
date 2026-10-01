import { createBrowserIdentityPersistence } from "../sdk/system/identity/internal/browser-identity-persistence.ts";
import { bindIdentityPersistence } from "../sdk/system/identity/internal/identity-persistence.ts";

const persistence = createBrowserIdentityPersistence();
const unbind = bindIdentityPersistence(persistence);
export function disposeIdentityPersistence(): Promise<void> {
  unbind();
  return persistence.dispose();
}
