// Renderer-owned document rules for semantic shell surfaces. Widget layout
// and paint remain in the widget tree; these rules only stop the taskbar's
// and Start menu's motion when the user asks for reduced motion.

const SHELL_MOTION_CSS = ["#yore-taskbar", "#yore-start-menu"]
  .map(
    (id) => `@media (prefers-reduced-motion: reduce) {
  ${id},
  ${id} * {
    animation-duration: 0s !important;
    transition-duration: 0s !important;
  }
}`,
  )
  .join("\n");

let adopted = false;

/** Adopt the shell's motion rules into the document, once. */
export function adoptShellRendererStyles(): void {
  if (adopted || typeof document === "undefined") return;
  adopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(SHELL_MOTION_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}
