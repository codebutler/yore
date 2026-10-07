// Run through the repo-pinned agent-browser on the production-shaped server.
// Computed-style comparison, not native font availability or physical input.
export async function probeRichMetrics() {
  const { resolveRichTextMetrics } = await import("/sdk/platform/renderer/rich-text-metrics.ts");
  const { parseRichStyle } = await import("/sdk/platform/renderer/rich-text-style.ts");
  const environment = { rootSize: parseFloat(getComputedStyle(document.documentElement).fontSize),
    absoluteSizes: { "xx-small": 9, "x-small": 10, small: 13, medium: 16,
      large: 18, "x-large": 24, "xx-large": 32, "xxx-large": 48 } };
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;visibility:hidden;font-family:serif;font-size:14px;line-height:1.5";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = "<style>h1{font-size:1.8em}</style><span>x</span><h1>x</h1>";
  document.body.append(host);
  let checks = 0;
  const parent = { size: 14, lineHeight: 1.5 };
  const verify = (element, style, defaults = parent, reverted = defaults) => {
    element.setAttribute("style", style);
    const actual = getComputedStyle(element);
    const resolved = resolveRichTextMetrics(parent, parseRichStyle(style), environment, defaults, reverted);
    if (Math.abs(parseFloat(actual.fontSize) - resolved.size) > 0.001)
      throw new Error(`Font size differs for ${style}: ${actual.fontSize} / ${resolved.size}`);
    checks++;
    const height = typeof resolved.lineHeight === "number" ? resolved.size * resolved.lineHeight
      : typeof resolved.lineHeight === "object" ? resolved.lineHeight.value : null;
    if (height !== null) {
      if (Math.abs(parseFloat(actual.lineHeight) - height) > 0.001)
        throw new Error(`Line height differs for ${style}: ${actual.lineHeight} / ${height}`);
      checks++;
    }
  };
  try {
    for (const value of ["xx-small", "small", "medium", "xxx-large", "larger", "smaller", "12pt", "150%", "2em", "1rem"])
      verify(root.querySelector("span"), `font-size:${value}`);
    for (const style of ["font:12pt/150% serif", "font-size:20px;line-height:1.5",
      "font-size:20px;line-height:2em", "font-size:18px!important;font:italic 12px/2 serif"])
      verify(root.querySelector("span"), style);
    for (const value of ["inherit", "initial", "revert", "revert-layer"])
      verify(root.querySelector("h1"), `font-size:${value}`,
        { size: 25.2, lineHeight: 1.5 }, { size: 28, lineHeight: 1.5 });
    return { checks, passed: true };
  } finally { host.remove(); }
}
