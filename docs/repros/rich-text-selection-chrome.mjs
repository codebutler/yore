// Real browser-owned surface: selection paint must not become document data.
export async function probeSelectionChrome() {
  const { RichTextSurface } = await import("/sdk/platform/renderer/dom/rich-text.ts");
  const { richTextOptions } = await import("/sdk/platform/renderer/dom/rich-text-recipes.ts");
  const host = document.createElement("div");
  document.body.append(host);
  const surface = new RichTextSurface(host, richTextOptions("word-processor", () => false));
  const results = [];
  try {
    for (const classes of ["fancytext", "fancytext selected", "fancytext  authored", "fancytext\tauthored"]) {
      surface.setHtml(`<p>a<svg class="${classes}" width="90" height="30"><text y="22">Art</text></svg>b<svg class="fancytext"><text>Two</text></svg></p>`);
      const baseline = surface.getHtml(), nodes = JSON.stringify(surface.getNodes());
      const standalone = surface.getStandaloneHtml();
      const first = surface.embedAt(1), second = surface.embedAt(3);
      surface.setEmbedSelected(first.id);
      const selected = surface.contentHost().querySelector("svg").classList.contains("selected");
      const reads = surface.getHtml() === baseline && await surface.checkpointHtml() === baseline;
      const exports = surface.getStandaloneHtml() === standalone && JSON.stringify(surface.getNodes()) === nodes;
      surface.setEmbedSelected(second.id);
      const switched = surface.getHtml() === baseline;
      surface.setEmbedSelected(null);
      const restored = surface.getHtml() === baseline && surface.contentHost().querySelector("svg").getAttribute("class") === classes;
      results.push({ selected, reads, exports, switched, restored });
    }
    return { cases: results.length, allPass: results.every(value => Object.values(value).every(Boolean)), results };
  } finally { surface.dispose(); host.remove(); }
}
