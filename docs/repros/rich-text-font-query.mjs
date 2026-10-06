// Browser compatibility probe: queries the existing RichTextSurface.
// Records selection-boundary behavior before replacing queryCommandState.
(async () => {
  const { RichTextSurface } = await import("/sdk/platform/renderer/dom/rich-text.ts");
  const { richTextOptions } = await import("/sdk/platform/renderer/dom/rich-text-recipes.ts");
  const h = document.createElement("div");
  document.body.append(h);
  const s = new RichTextSurface(
    h,
    richTextOptions("word-processor", () => false),
  );
  const rows = [];
  try {
    for (const html of [
      "<b>ab</b>cd",
      "ab<b>cd</b>",
      "<b>ab</b><p>cd</p>",
      "<p><b>ab</b></p><p>cd</p>",
      "<p><b><br></b></p>",
      '<span style="font-weight:550">ab</span>',
      '<span style="font-weight:600">ab</span>',
      '<span style="font-style:oblique">ab</span>',
    ]) {
      s.setHtml(html);
      for (let from = 0; from <= s.getText().length; from++)
        for (let to = from; to <= s.getText().length; to++) {
          s.select({ from, to });
          s.contentHost().focus();
          rows.push({ html, from, to, active: [...s.formatState(["bold", "italic"]).active] });
        }
    }
  } finally {
    s.dispose();
    h.remove();
  }
  return rows;
})();
