// Font-loading capability for code that measures rendered text.

export function fontsReady(): Promise<void> {
  const fonts = document.fonts;
  return fonts ? fonts.ready.then(() => undefined) : Promise.resolve();
}
