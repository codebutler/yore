export { projectBrowserPreferences } from "./renderer/dom/theme.ts";

/** OS observations and document projection. No persisted preference policy. */
export function browserOsPreferences() {
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  return {
    read: () => ({ dark: dark.matches, reducedMotion: motion.matches }),
    subscribe(listener: () => void) {
      dark.addEventListener("change", listener);
      motion.addEventListener("change", listener);
      return () => {
        dark.removeEventListener("change", listener);
        motion.removeEventListener("change", listener);
      };
    },
  };
}
