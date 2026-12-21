// Browser-only document geometry. This classic script runs at the end of the
// parsed body, before a service worker or TypeScript is needed for the desktop.
(() => {
  const root = document.documentElement;
  for (const element of [root, document.body]) {
    Object.assign(element.style, {
      margin: "0",
      padding: "0",
      width: "100%",
      height: "100%",
      overflow: "hidden",
      overscrollBehavior: "none",
      background: "var(--bg-desktop, var(--bg-button))",
      touchAction: "manipulation",
    });
  }
  root.style.colorScheme = root.getAttribute("data-color-scheme") ?? "light dark";
  const screen = document.getElementById("yore-screen");
  if (screen) screen.style.display = "contents";
  const content = document.getElementById("content");
  if (content) {
    Object.assign(content.style, {
      position: "fixed",
      inset: "0",
      zIndex: "var(--z-desktop)",
      opacity: "0",
      transition: "opacity 0.3s ease",
      pointerEvents: "none",
    });
  }
})();
