// Runs synchronously before linked CSS paints, without service-worker support.
// Keep the preference key aligned with appearance/internal/accent-prefs.ts.
try {
  const accent = localStorage.getItem("yore.accent");
  if (accent) document.documentElement.setAttribute("data-accent", accent);
} catch {
  // Blocked storage leaves the default theme in place.
}
