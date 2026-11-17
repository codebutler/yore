/** Private AppKit-to-renderer mechanics. This chooses no activation policy. */
/** @param {number} appKitButtonNumber */
export function semanticMouseButton(appKitButtonNumber) {
  if (!Number.isSafeInteger(appKitButtonNumber) || appKitButtonNumber < 0)
    throw new Error("Invalid AppKit mouse button number");
  if (appKitButtonNumber === 1) return 2; // AppKit right -> semantic/browser right.
  if (appKitButtonNumber === 2) return 1; // AppKit middle -> semantic/browser middle.
  return appKitButtonNumber;
}
