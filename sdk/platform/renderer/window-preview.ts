import { hostsEnabled } from "./dom/compositor.ts";

interface PreviewOwner {
  readonly available: () => boolean;
  readonly previous: PreviewOwner | null;
  active: boolean;
}
let owner: PreviewOwner | null = null;
/** Renderer-owned support for the shared Canvas window-mirror contract. */
export function registerWindowPreviews(available: () => boolean): () => void {
  const receipt: PreviewOwner = { available, previous: owner, active: true };
  owner = receipt;
  return () => {
    if (!receipt.active) return;
    receipt.active = false;
    if (owner !== receipt) return;
    owner = receipt.previous;
    while (owner && !owner.active) owner = owner.previous;
  };
}
export function previewCaptureEnabled(): boolean {
  return owner ? owner.available() : hostsEnabled();
}
