// Toolkit-owned taskbar styles. Widget roots carry their base, state, edge,
// and mobile styling through fluent modifiers; this sheet contains only the
// document/media rules that cannot be expressed on one retained Widget.

let adopted = false;
let startMenuAdopted = false;

const TASKBAR_CSS = `
body.saver-active #yore-taskbar {
  display: none !important;
}

@media (max-width: 640px) {
  html:not(.mobile) #yore-clock-date {
    display: none;
  }
  html:not(.mobile) #yore-quick-launch {
    max-width: 84px;
  }
}

@media (prefers-reduced-motion: reduce) {
  #yore-taskbar,
  #yore-taskbar * {
    animation-duration: 0s !important;
    transition-duration: 0s !important;
  }
}
`;

const START_MENU_CSS = `
@media (prefers-reduced-motion: reduce) {
  #yore-start-menu,
  #yore-start-menu * {
    animation-duration: 0s !important;
    transition-duration: 0s !important;
  }
}
`;

/**
 * Adopts the taskbar's document/media CSS onto `document.adoptedStyleSheets`.
 * Idempotent — safe to call from multiple import sites; only constructs and
 * pushes the sheet once.
 */
export function adoptTaskbarStyles(): void {
  if (adopted) return;
  adopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(TASKBAR_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/** Adopts the Start menu's document/media CSS. Widget-local styles remain
 * owned by the retained Start menu tree. */
export function adoptStartMenuStyles(): void {
  if (startMenuAdopted) return;
  startMenuAdopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(START_MENU_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}
