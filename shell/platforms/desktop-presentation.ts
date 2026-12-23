// What a renderer does as the desktop comes up, apart from the desktop
// runtime (./yoreos.ts) so a single-app root names the plain one without
// carrying the desktop.

/** What a renderer does as the desktop comes up. Most do nothing; the DOM
 * renderer's html-in-canvas compositor takes the desktop over. */
export interface DesktopPresentation {
  /** The taskbar is mounted. */
  shellMounted(): void;
  /** The desktop icons are placed. */
  desktopLaidOut(): void;
  /** No system under this desktop takes Alt+Tab: it switches windows here. */
  readonly ownsAltTab?: boolean;
}

/** A renderer that draws the desktop with nothing extra to set up. */
export const PLAIN_DESKTOP_PRESENTATION: DesktopPresentation = Object.freeze({
  shellMounted() {},
  desktopLaidOut() {},
});
