// Compare the inherited typography compiler with the production Page profile.
export async function probeRichTypography() {
  const { resolveRichElementTypography } = await import("/sdk/platform/renderer/rich-text-typography.ts");
  const { parseRichFontFamilies } = await import("/sdk/platform/renderer/rich-text-families.ts");
  const { richTextOptions } = await import("/sdk/platform/renderer/dom/rich-text-recipes.ts");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;visibility:hidden";
  const shadow = host.attachShadow({mode:"open"});
  const sheet = document.createElement("style");
  sheet.textContent = richTextOptions("word-processor", () => false).contentCss;
  shadow.append(sheet);
  const editor = document.createElement("div"); editor.className = "write-editor"; shadow.append(editor);
  document.body.append(host);
  let checks = 0;
  try {
    const initial = document.createElement("span"); initial.style.fontFamily = "initial"; editor.append(initial);
    const initialFamilies = parseRichFontFamilies(getComputedStyle(initial).fontFamily); initial.remove();
    const pre = document.createElement("pre"); editor.append(pre);
    const monoFamilies = parseRichFontFamilies(getComputedStyle(pre).fontFamily); pre.remove();
    const environment = { initialFamilies, monoFamilies, metrics: () => ({ rootSize: parseFloat(getComputedStyle(document.documentElement).fontSize), absoluteSizes: { "xx-small":9,"x-small":10,small:13,medium:16,large:18,"x-large":24,"xx-large":32,"xxx-large":48 } }) };
    const parent = { families: parseRichFontFamilies(getComputedStyle(editor).fontFamily), size:14,lineHeight:1.5,weight:400,style:"normal" };
    const verify = (tag, attrs, inherited = parent, container = editor) => {
      const element = document.createElement(tag);
      for (const [key,value] of Object.entries(attrs)) element.setAttribute(key,value);
      element.append("Typography"); container.append(element);
      const resolved = resolveRichElementTypography(inherited, { namespace:element.namespaceURI, tagName:element.tagName, attributes:attrs }, environment);
      const actual = getComputedStyle(element);
      for (const [key,value] of [["fontSize",resolved.size],["fontWeight",resolved.weight]]) {
        if (Math.abs(parseFloat(actual[key])-value)>0.001) throw new Error(`${tag} ${JSON.stringify(attrs)} ${key}: ${actual[key]} / ${value}`);
        checks++;
      }
      if (actual.fontStyle !== resolved.style || JSON.stringify(parseRichFontFamilies(actual.fontFamily)) !== JSON.stringify(resolved.families)) throw new Error(`Font mismatch ${tag} ${JSON.stringify(attrs)}: ${actual.fontStyle}/${resolved.style}; ${actual.fontFamily}/${JSON.stringify(resolved.families)}`);
      checks += 2;
      const line = typeof resolved.lineHeight === "number" ? resolved.lineHeight*resolved.size : typeof resolved.lineHeight === "object" ? resolved.lineHeight.value : null;
      if (line !== null) {
        if (Math.abs(parseFloat(actual.lineHeight)-line)>0.001) throw new Error(`Line height mismatch ${tag}: ${actual.lineHeight} / ${line}`);
        checks++;
      }
      return { element,resolved };
    };
    for (const tag of ["h1","h2","h3","h4","h5","h6","b","strong","i","em","blockquote","pre","code","small","big","sub","sup"]) verify(tag,{});
    for (const keyword of ["inherit","initial","revert","revert-layer"]) {
      verify("h1",{style:`font-size:${keyword}`});
      verify("blockquote",{style:`font-style:${keyword}`});
    }
    verify("pre",{style:"font-family:revert"});
    verify("font",{face:"Arial",size:"+1"});
    verify("font",{face:"Arial",size:"7",style:"all:revert"});
    const outer = verify("span",{style:"font:20px/150% Arial"});
    verify("small",{},outer.resolved,outer.element);
    return {checks,passed:true};
  } finally { host.remove(); }
}
