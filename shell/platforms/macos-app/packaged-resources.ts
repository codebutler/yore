// Where a packaged app's resources are read: the bundle's
// `Contents/Resources/app` (the build rewrites `import.meta.url` to the
// resource it names there, compiled-resource-paths.mjs), or the checkout
// when the app runs from source (a test).

/** The resource root, a `file:` URL ending in `/`. */
export function packagedResourceRoot(): string {
  return new URL("../../../", import.meta.url).href;
}
