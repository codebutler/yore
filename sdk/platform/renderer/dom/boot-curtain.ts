// Renderer-owned realization of the full-screen boot curtain.

export interface BootCurtain {
  readonly kind: "boot-curtain";
}

const elements = new WeakMap<BootCurtain, HTMLDivElement>();

function create(className: string): BootCurtain {
  const token: BootCurtain = { kind: "boot-curtain" };
  const element = document.createElement("div");
  element.className = className;
  document.body.appendChild(element);
  elements.set(token, element);
  return token;
}

/** Mount the opaque curtain used while the desktop boots behind it. */
export function mountBootCurtain(): BootCurtain {
  const early = document.getElementById("yore-boot");
  if (early instanceof HTMLDivElement) {
    const token: BootCurtain = { kind: "boot-curtain" };
    early.removeAttribute("id"); // The live DOM presentation now owns this surface.
    early.replaceChildren();
    elements.set(token, early);
    return token;
  }
  return create("boot-curtain visible");
}

/** Mount and animate a curtain over a currently visible desktop. */
export function mountEnteringBootCurtain(): BootCurtain {
  const curtain = create("boot-curtain fade-in");
  const element = elements.get(curtain);
  requestAnimationFrame(() => {
    element?.classList.remove("fade-in");
    element?.classList.add("visible");
  });
  return curtain;
}

/** Fade out and detach a previously mounted curtain. */
export function dismissBootCurtain(curtain: BootCurtain): void {
  const element = elements.get(curtain);
  if (!element) return;
  readouts.delete(curtain);
  elements.delete(curtain);
  element.classList.add("closing");
  setTimeout(() => element.remove(), 220);
}

// Milestone progress, driven by completed boot work rather than timers.

const SEGMENTS = 24;

interface Readout {
  root: HTMLDivElement;
  segments: HTMLSpanElement[];
  pct: HTMLDivElement;
  label: HTMLDivElement;
}

const readouts = new WeakMap<BootCurtain, Readout>();

function div(className: string, text = ""): HTMLDivElement {
  const el = document.createElement("div");
  el.className = className;
  el.textContent = text;
  return el;
}

function buildReadout(host: HTMLDivElement): Readout {
  const root = div("boot-readout");
  const bar = div("boot-readout-bar");
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Boot progress");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  const segments: HTMLSpanElement[] = [];
  for (let i = 0; i < SEGMENTS; i++) {
    const seg = document.createElement("span");
    bar.appendChild(seg);
    segments.push(seg);
  }
  const pct = div("boot-readout-pct");
  const label = div("boot-readout-label");
  label.setAttribute("role", "status");
  root.append(
    div("boot-readout-ticks left"),
    div("boot-readout-ticks right"),
    div("boot-readout-title", "YoreOS"),
    bar,
    pct,
    label,
  );
  host.appendChild(root);
  return { root, segments, pct, label };
}

/** Show, update, or (with `null`) remove the curtain's loading readout. */
export function setBootCurtainReadout(
  curtain: BootCurtain,
  readout: { label: string; fraction: number } | null,
): void {
  let current = readouts.get(curtain);
  if (!readout) {
    current?.root.remove();
    readouts.delete(curtain);
    return;
  }
  if (!current) {
    const host = elements.get(curtain);
    if (!host) return;
    current = buildReadout(host);
    readouts.set(curtain, current);
  }
  const fraction = Math.max(0, Math.min(1, readout.fraction));
  const lit = Math.round(fraction * SEGMENTS);
  current.segments.forEach((seg, i) => seg.classList.toggle("on", i < lit));
  current.root
    .querySelector('[role="progressbar"]')
    ?.setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
  current.pct.textContent = `${Math.round(fraction * 100)}%`;
  current.label.textContent = readout.label;
}
