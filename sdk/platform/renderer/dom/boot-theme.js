// Runs synchronously before linked CSS paints, without service-worker support.
// Keep preference keys aligned with appearance/internal/{accent,color-scheme}-prefs.ts.
try {
  const accent = localStorage.getItem("yore.accent");
  if (accent) document.documentElement.setAttribute("data-accent", accent);
  const choice = localStorage.getItem("yore.colorScheme");
  const scheme =
    choice === "light" || choice === "dark"
      ? choice
      : matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  document.documentElement.setAttribute("data-color-scheme", scheme);
  document.documentElement.style.colorScheme = scheme;
  // Keep in sync with sdk/platform/mono-font-prefs.ts. This runs before CSS
  // paints; font-assets.ts reads the same key when the desktop modules start.
  // Spleen is the terminal default; Departure Mono is the code default.
  // The defaults need no attributes; theme-colors.css styles the rest.
  const mono = localStorage.getItem("yore.monospaceFont");
  if (mono === "departure" || mono === "iosevka" || mono === "krypton") {
    document.documentElement.setAttribute("data-mono-font", mono);
  }
  const code = localStorage.getItem("yore.codeFont");
  if (code === "spleen" || code === "iosevka" || code === "krypton") {
    document.documentElement.setAttribute("data-code-font", code);
  }
} catch {
  // Blocked storage leaves the default theme in place.
}
