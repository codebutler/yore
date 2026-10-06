// Renderer-owned realization of semantic widget tooltips and legacy
// light-DOM `data-tooltip` targets. Native nodes and pointer events stay on
// this side of the renderer boundary.

const TOOLTIP_CSS = `
.yore-tooltip {
  position: fixed;
  z-index: 1100;
  padding: 3px 8px;
  border: 1px solid rgb(var(--c-accent) / 0.6);
  background: var(--bg-window);
  box-shadow: 1px 1px 0 rgb(var(--c-accent) / 0.25);
  font-family: "VT323", monospace;
  font-size: 12px;
  letter-spacing: 0.02em;
  color: rgb(var(--c-fg) / 0.95);
  max-width: 280px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  opacity: 0;
  transform: translateY(2px);
  transition: opacity 90ms ease-out, transform 90ms ease-out;
}
.yore-tooltip.open { opacity: 1; transform: translateY(0); }
.yore-tooltip.measuring {
  left: -10000px !important;
  top: -10000px !important;
  opacity: 0 !important;
  transition: none;
}
`;

const SHOW_DELAY_MS = 350;
const GAP_PX = 6;
const widgetText = new WeakMap<HTMLElement, string>();
let tooltipElement: HTMLDivElement | null = null;
let showTimer: ReturnType<typeof setTimeout> | null = null;
let currentTarget: HTMLElement | null = null;
let installed = false;

function shouldShow(): boolean {
  return !matchMedia("(pointer: coarse)").matches;
}

function ensureTooltip(): HTMLDivElement {
  if (tooltipElement) return tooltipElement;
  tooltipElement = document.createElement("div");
  tooltipElement.className = "yore-tooltip";
  document.body.appendChild(tooltipElement);
  return tooltipElement;
}

function targetText(target: HTMLElement): string | null {
  return widgetText.get(target) ?? target.dataset.tooltip ?? null;
}

function hideTooltip(): void {
  if (showTimer !== null) clearTimeout(showTimer);
  showTimer = null;
  tooltipElement?.classList.remove("open");
  currentTarget = null;
}

function placeTooltip(target: HTMLElement): void {
  if (!target.isConnected) return hideTooltip();
  const text = targetText(target);
  if (!text) return hideTooltip();
  const tooltip = ensureTooltip();
  tooltip.textContent = text;
  tooltip.classList.add("measuring", "open");
  const targetBounds = target.getBoundingClientRect();
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  const left = Math.max(
    4,
    Math.min(window.innerWidth - width - 4, targetBounds.left + targetBounds.width / 2 - width / 2),
  );
  let top = targetBounds.top - height - GAP_PX;
  if (top < 4) top = targetBounds.bottom + GAP_PX;
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
  tooltip.classList.remove("measuring");
}

function beginTooltip(target: HTMLElement): void {
  if (!shouldShow() || !targetText(target)) return;
  hideTooltip();
  currentTarget = target;
  showTimer = setTimeout(() => placeTooltip(target), SHOW_DELAY_MS);
}

/** Attach one semantic widget's tooltip behavior to its native realization. */
export function attachDomTooltip(target: HTMLElement, text: string | null): (() => void) | null {
  if (text === null) {
    widgetText.delete(target);
    if (currentTarget === target) hideTooltip();
    return null;
  }
  widgetText.set(target, text);
  const enter = () => beginTooltip(target);
  const leave = (event: PointerEvent) => {
    if (currentTarget !== target) return;
    if (event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return;
    hideTooltip();
  };
  target.addEventListener("pointerenter", enter);
  target.addEventListener("pointerleave", leave);
  target.addEventListener("pointerdown", hideTooltip);
  return () => {
    target.removeEventListener("pointerenter", enter);
    target.removeEventListener("pointerleave", leave);
    target.removeEventListener("pointerdown", hideTooltip);
    widgetText.delete(target);
    if (currentTarget === target) hideTooltip();
  };
}

/** Install the one desktop tooltip layer used by all DOM-rendered trees. */
export function installDomTooltips(): void {
  if (installed) return;
  // Renderer modules are imported by headless program tests too. The tooltip
  // layer has no meaning without a document or constructable stylesheets.
  if (typeof CSSStyleSheet === "undefined" || typeof document === "undefined") return;
  installed = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(TOOLTIP_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  document.addEventListener("pointerover", (event) => {
    if (!shouldShow() || !(event.target instanceof Element)) return;
    const target = event.target.closest("[data-tooltip]");
    if (!(target instanceof HTMLElement) || target === currentTarget) return;
    beginTooltip(target);
  });
  document.addEventListener("pointerout", (event) => {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest("[data-tooltip]");
    if (!(target instanceof HTMLElement) || target !== currentTarget) return;
    if (event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return;
    hideTooltip();
  });
  document.addEventListener("pointerdown", hideTooltip, true);
}
