// Font-loading capability for code that measures rendered text.

export function fontsReady(): Promise<void> {
  if (typeof document === "undefined") return Promise.resolve();
  const fonts = document.fonts;
  return fonts ? fonts.ready.then(() => undefined) : Promise.resolve();
}
