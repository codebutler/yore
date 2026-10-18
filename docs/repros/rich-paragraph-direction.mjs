// Compare base-direction punctuation and insertion geometry through actual
// Chromium inline layout and the shared CanvasKit paragraph caller.
export async function probeRichParagraphDirection() {
  const [{createBrowserCanvasKitLoader}, {NativeFontCollection}, {singleFaceFontAssets}, {SkiaParagraphText}] = await Promise.all([
    import('/sdk/platform/renderer/dom/canvas-presentation.ts'),
    import('/sdk/platform/renderer/native-font-collection.ts'),
    import('/sdk/platform/font-assets.ts'),
    import('/sdk/platform/renderer/skia-paragraph.ts'),
  ]);
  const kit = await createBrowserCanvasKitLoader(document)();
  const bytes = await (await fetch('/fonts/MonaspaceKryptonVar.woff2')).arrayBuffer();
  const face = new FontFace('RichDirectionProbe', bytes);
  await face.load();
  document.fonts.add(face);
  const fonts = new NativeFontCollection(kit, singleFaceFontAssets({ui:bytes}));
  const text = new SkiaParagraphText(kit, fonts);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;visibility:hidden;width:400px;font-family:RichDirectionProbe;font-size:20px;font-weight:400;font-variation-settings:"wght" 400;line-height:28px;letter-spacing:0;text-align:left;white-space:pre';
  host.textContent = 'abc 123!';
  document.body.append(host);
  const results=[];
  try {
    for (const direction of ['ltr','rtl']) {
      host.style.direction=direction;
      const range=document.createRange();range.setStart(host.firstChild,7);range.setEnd(host.firstChild,8);
      const punctuation=range.getBoundingClientRect().left-host.getBoundingClientRect().left;
      range.setStart(host.firstChild,0);range.setEnd(host.firstChild,0);
      const caret=range.getBoundingClientRect().left-host.getBoundingClientRect().left;
      const shape=text.editingLayout(host.textContent,{family:'ui',size:20,lineHeight:1.4,direction},400);
      try {
        const skiaPunctuation=shape.ranges(7,8)[0].left;
        const skiaCaret=shape.caret(0,1).left;
        if ((punctuation<caret)!==(direction==='rtl') || (skiaPunctuation<skiaCaret)!==(direction==='rtl')) throw new Error('Base direction did not reorder punctuation');
        // Chromium quantizes inline geometry to a 1/64 CSS-pixel layout grid.
        if (Math.abs(punctuation-skiaPunctuation)>1/64 || Math.abs(caret-skiaCaret)>1/64) throw new Error('Base-direction geometry diverged');
        results.push({direction,dom:{punctuation,caret},skia:{punctuation:skiaPunctuation,caret:skiaCaret}});
      } finally {shape.dispose();}
    }
    return results;
  } finally {host.remove();text.dispose();fonts.dispose();document.fonts.delete(face);}
}
