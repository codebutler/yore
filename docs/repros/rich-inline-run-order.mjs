// Browser counterpart of the direct native paragraph diagnostic. Uses the same
// bundled physical face; reports observed geometry without changing the editor.
export async function probeRichInlineRunOrder(parentLineHeight = "1.2") {
  const font = new FontFace("YoreInlineMetricProbe", 'url("/fonts/MonaspaceKryptonVar.woff2")');
  await font.load();
  document.fonts.add(font);
  const host=document.createElement("div");
  host.style.cssText='position:fixed;visibility:hidden;width:500px;font-family:YoreInlineMetricProbe;font-size:20px;line-height:1.2';
  host.style.lineHeight = parentLineHeight;
  document.body.append(host);
  const results=[];
  try {
    for(const heights of [["1","normal"],["normal","1"],["0","normal"],["normal","0"],["0"],["80px"],["80.5px"],["160px"]]) {
      host.replaceChildren();
      for(const height of heights) {
        const span=document.createElement("span");span.style.fontSize="40px";span.style.lineHeight=height;span.textContent="word";host.append(span);
      }
      host.append("\u200b");
      results.push({authored:heights,height:host.getBoundingClientRect().height});
    }
    return results;
  }finally{host.remove();document.fonts.delete(font);}
}
