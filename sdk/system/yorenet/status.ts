/**
 * Hook for opening the YoreNet Status window without apps importing shell tray chrome.
 *
 * @wren-hidden
 */

let opener: (() => Promise<void>) | null = null;

/** Registered by `shell/tray/yorenet.ts` during desktop boot. */
export function registerNetworkStatusOpener(fn: (() => Promise<void>) | null): void {
  opener = fn;
}

/** Open the YoreNet Status window if a desktop tray host is registered. */
export async function openNetworkStatus(): Promise<void> {
  if (!opener) {
    throw new Error("YoreNet Status window host is not registered");
  }
  await opener();
}
