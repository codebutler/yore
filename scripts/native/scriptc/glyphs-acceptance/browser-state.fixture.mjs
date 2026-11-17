// Serialized by browser.mjs and evaluated only through agent-browser.
export function browserState() {
  const frame = document.querySelector('.yore-window[app="glyphs"]');
  if (!frame) return { mounted: false, visible: false, tiles: [] };
  const body = frame.querySelector(".yore-window-body");
  const root = body?.shadowRoot;
  if (!body || !root) throw new Error("Glyphs content shadow root is missing");
  /** @param {Element} element */
  const rect = (element) => {
    const r = element.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };
  /** @param {Element} element */
  const style = (element) =>
    element instanceof HTMLElement || element instanceof SVGElement ? element.style : undefined;
  const nodes = [...root.querySelectorAll("*")];
  const grid = nodes.find(
    (node) => node.getAttribute("role") !== "navigation" && style(node)?.overflow === "auto",
  );
  const tiles = nodes
    .filter((node) => node.hasAttribute("aria-selected") && node.getAttribute("role") !== "button")
    .map((node) => {
      const image = node.querySelector("img");
      const mask = [...node.querySelectorAll("*")].find((child) => style(child)?.maskImage);
      const source =
        image?.getAttribute("src") ?? (mask ? style(mask)?.maskImage : undefined) ?? "";
      const path = source.match(/img\/(?:icons|cursors)\/[^"')]+/)?.[0] ?? "";
      return {
        label: node.getAttribute("aria-label"),
        path,
        selected: node.getAttribute("aria-selected") === "true",
        imageLoaded: image ? image.complete && image.naturalWidth > 0 : null,
        rect: rect(node),
      };
    });
  return {
    mounted: true,
    visible: getComputedStyle(frame).display !== "none" && getComputedStyle(frame).opacity === "1",
    frame: rect(frame),
    content: rect(body),
    search: frame.querySelector("input")?.value ?? "",
    status: root.querySelector('[data-yore-recipe="status-bar"]')?.textContent ?? "",
    sidebar: [...root.querySelectorAll('[role="navigation"] [role="button"]')].map((row) => ({
      label: row.firstElementChild?.textContent,
      count: Number(row.lastElementChild?.textContent),
      selected: row.getAttribute("aria-selected") === "true",
      rect: rect(row),
    })),
    grid: grid
      ? { ...rect(grid), scrollTop: grid.scrollTop, scrollHeight: grid.scrollHeight }
      : null,
    tiles,
    font: getComputedStyle(frame).fontFamily,
    fonts: [...document.fonts]
      .filter((font) => font.status === "loaded")
      .map((font) => font.family),
    assetsRequested: performance
      .getEntriesByType("resource")
      .filter((entry) => /\/(?:img\/(?:icons|cursors)|fonts)\//.test(entry.name))
      .map((entry) => new URL(entry.name).pathname),
  };
}
