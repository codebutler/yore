// Computed-style evidence only; OS font availability is tested through native FFI.
export async function probeRichFamilies() {
  const { parseRichFontFamilies, resolveRichFontFamilies } = await import("/sdk/platform/renderer/rich-text-families.ts");
  const { parseRichStyle } = await import("/sdk/platform/renderer/rich-text-style.ts");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;visibility:hidden;font-family:Arial";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = "<style>span{font-family:monospace}</style><span>x</span>";
  document.body.append(host);
  const element = root.querySelector("span");
  // Initial family is browser/host policy (Chromium on macOS reports Times).
  element.style.fontFamily = "initial";
  const initial = parseRichFontFamilies(getComputedStyle(element).fontFamily);
  const parent = parseRichFontFamilies("Arial"), defaults = parseRichFontFamilies("monospace");
  let checks = 0;
  try {
    for (const style of ["", "font-family:inherit", "all:unset", "font-family:initial", "font-family:revert", "font-family:revert-layer",
      'font-family:"serif",serif', String.raw`font-family:Times New Roman,s\65 rif`, 'font-family:"A,B",Arial',
      'font:italic 12pt "Times New Roman",serif', 'font-family:Arial!important;font:14px serif', 'font-family:Arial;font-family:???']) {
      element.setAttribute("style", style);
      const actual = parseRichFontFamilies(getComputedStyle(element).fontFamily);
      const resolved = resolveRichFontFamilies(parent, parseRichStyle(style), initial, defaults, parent);
      if (JSON.stringify(actual) !== JSON.stringify(resolved)) throw new Error(`Family mismatch for ${style}: ${JSON.stringify({actual,resolved})}`);
      checks++;
    }
    return { checks, passed: true };
  } finally { host.remove(); }
}
