// Runs synchronously before linked CSS paints, without service-worker support.
// Keep the preference key aligned with appearance/internal/accent-prefs.ts.
try {
  const accent = localStorage.getItem("yore.accent");
  if (accent) document.documentElement.setAttribute("data-accent", accent);
  // Keep in sync with sdk/platform/mono-font-prefs.ts. This runs before CSS
  // paints; font-assets.ts reads the same key when the desktop modules start.
  if (localStorage.getItem("yore.monospaceFont") === "krypton") {
    document.documentElement.setAttribute("data-mono-font", "krypton");
  }
} catch {
  // Blocked storage leaves the default theme in place.
}
