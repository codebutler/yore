// Plain JavaScript: the same readout runs before and after TypeScript loads.
// Its look is BOOT_LOOK (boot-look.js), written inline: no stylesheet has to
// load before the page can show it.
import { BOOT_LOOK, litSegments } from "../boot-look.js";

/**
 * One host's readout: its elements and the running indeterminate light.
 * @typedef {{
 *   root: HTMLElement,
 *   bar: HTMLElement,
 *   segments: HTMLElement[],
 *   label: HTMLElement,
 *   animations: Animation[],
 *   indeterminate?: boolean,
 * }} Readout
 */

/** @type {WeakMap<HTMLElement, Readout>} */
const readouts = new WeakMap();
/** @param {number} opacity */
const accent = (opacity) => `rgb(var(--c-accent) / ${String(opacity)})`;
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** @param {Partial<CSSStyleDeclaration>} style
 * @param {string} text */
function div(style, text = "") {
  const element = document.createElement("div");
  Object.assign(element.style, style);
  element.textContent = text;
  return element;
}

/** The curtain's own box: the window colour under the wash and scanlines. */
export function bootCurtainStyle() {
  const { wash, scanlines } = BOOT_LOOK;
  const line = accent(scanlines.accentOpacity);
  const half = scanlines.periodPx / 2;
  return {
    position: "fixed",
    inset: "0",
    zIndex: "var(--z-curtain)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    transition: reducedMotion() ? "none" : `opacity ${String(BOOT_LOOK.fadeMs)}ms ease-out`,
    backgroundColor: "var(--bg-window)",
    backgroundImage:
      `repeating-linear-gradient(0deg, transparent 0px, transparent ${String(half)}px, ${line} ${String(half)}px, ${line} ${String(scanlines.periodPx)}px), ` +
      `linear-gradient(${String(wash.angleDegrees)}deg, ${accent(wash.accentOpacity)}, var(--bg-window))`,
  };
}

/** @param {"left" | "right"} side */
function ticks(side) {
  const t = BOOT_LOOK.ticks;
  return div({
    position: "absolute",
    top: t.verticalInset,
    bottom: t.verticalInset,
    [side]: `${String(t.inset)}px`,
    width: `${String(t.width)}px`,
    background: `repeating-linear-gradient(180deg, ${accent(t.accentOpacity)} 0 1px, transparent 1px ${String(t.periodPx)}px)`,
  });
}

/** @param {HTMLElement} host @returns {Readout} */
function createReadout(host) {
  const { title, bar: b, label: l } = BOOT_LOOK;
  const root = div({
    position: "absolute",
    inset: "0",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: `${String(BOOT_LOOK.readoutGap)}px`,
    pointerEvents: "none",
    color: accent(1),
    fontFamily: "'VT323', monospace",
  });
  const bar = div({ display: "flex", gap: `${String(b.gap)}px` });
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Boot progress");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  const segments = Array.from({ length: b.segments }, () => {
    const segment = document.createElement("span");
    Object.assign(segment.style, {
      width: `${String(b.width)}px`,
      height: `${String(b.height)}px`,
      border: `1px solid ${accent(b.borderOpacity)}`,
      boxSizing: "border-box",
    });
    bar.append(segment);
    return segment;
  });
  const label = div({
    letterSpacing: `${String(l.letterSpacing)}em`,
    fontSize: `${String(l.size)}px`,
    minHeight: "1em",
    opacity: String(l.opacity),
    textAlign: "center",
    maxWidth: l.maxWidth,
  });
  label.setAttribute("role", "status");
  root.append(
    ticks("left"),
    ticks("right"),
    div(
      { letterSpacing: `${String(title.letterSpacing)}em`, fontSize: `${String(title.size)}px` },
      title.text,
    ),
    bar,
    label,
  );
  host.append(root);
  /** @type {Readout} */
  const readout = { root, bar, segments, label, animations: [] };
  readouts.set(host, readout);
  return readout;
}

/** @param {Readout} readout @param {boolean} on */
function runIndeterminate(readout, on) {
  for (const animation of readout.animations) animation.cancel();
  readout.animations = [];
  if (!on) return;
  const { onOpacity, indeterminate: i } = BOOT_LOOK.bar;
  if (reducedMotion()) {
    for (const segment of readout.segments) segment.style.background = accent(i.stillOpacity);
    return;
  }
  const off = { background: "transparent" };
  readout.animations = readout.segments.map((segment, index) =>
    segment.animate(
      [
        { ...off, offset: 0 },
        { background: accent(onOpacity), offset: i.peakAt },
        { ...off, offset: i.offAt },
        { ...off, offset: 1 },
      ],
      { duration: i.periodMs, delay: index * i.staggerMs, iterations: Infinity },
    ),
  );
}

/** @param {HTMLElement} host
 * @param {{ label: string, fraction?: number }} progress */
export function updateBootReadout(host, progress) {
  const readout = readouts.get(host) ?? createReadout(host);
  const fraction = progress.fraction;
  const indeterminate = fraction === undefined;
  if (indeterminate !== readout.indeterminate) {
    readout.indeterminate = indeterminate;
    runIndeterminate(readout, indeterminate);
  }
  const lit = indeterminate ? 0 : litSegments(fraction);
  if (indeterminate) readout.bar.removeAttribute("aria-valuenow");
  else
    readout.bar.setAttribute(
      "aria-valuenow",
      String(Math.round(Math.max(0, Math.min(1, fraction)) * 100)),
    );
  if (!indeterminate)
    readout.segments.forEach((segment, index) => {
      segment.style.background = index < lit ? accent(BOOT_LOOK.bar.onOpacity) : "";
    });
  readout.label.textContent = progress.label;
}

/** @param {HTMLElement} host */
export function clearBootReadout(host) {
  const readout = readouts.get(host);
  if (readout) runIndeterminate(readout, false);
  readout?.root.remove();
  readouts.delete(host);
}

/** @param {string} label */
export async function showEarlyBootProgress(label) {
  // lib.dom assumes body exists; early boot can still be parsing the head.
  const hasBody = () => Boolean(document.body);
  if (!hasBody()) {
    await new Promise((resolve) => {
      document.addEventListener("DOMContentLoaded", resolve, { once: true });
    });
  }
  let host = document.getElementById("yore-boot");
  if (!host) {
    host = div(bootCurtainStyle());
    host.className = "boot-curtain";
    host.id = "yore-boot";
    document.body.append(host);
  }
  updateBootReadout(host, { label });
}
