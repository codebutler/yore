// Renderer-owned realization of the full-screen boot curtain.

import { prefersReducedMotion } from "../../preferences.ts";
import { scrambleText } from "../../text-scramble.ts";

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
  stopScramble(readouts.get(curtain));
  readouts.delete(curtain);
  elements.delete(curtain);
  element.classList.add("closing");
  setTimeout(() => element.remove(), 220);
}

// ── Loading readout (Cyber FX) ──────────────────────────────────────────
// A HUD drawn inside the curtain: title, segmented bar, percent, phase label,
// edge ticks. The caller supplies only a label and a 0..1 fraction; the
// elements and the label's decode-settle timer stay private here.

const SEGMENTS = 24;
const SCRAMBLE_MS = 300;
const SCRAMBLE_TICK_MS = 30;

interface Readout {
  root: HTMLDivElement;
  segments: HTMLSpanElement[];
  pct: HTMLDivElement;
  label: HTMLDivElement;
  target: string;
  timer: ReturnType<typeof setInterval> | null;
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
  const segments: HTMLSpanElement[] = [];
  for (let i = 0; i < SEGMENTS; i++) {
    const seg = document.createElement("span");
    bar.appendChild(seg);
    segments.push(seg);
  }
  const pct = div("boot-readout-pct");
  const label = div("boot-readout-label");
  root.append(
    div("boot-readout-ticks left"),
    div("boot-readout-ticks right"),
    div("boot-readout-title", "YORE // SYSTEM INITIALIZING"),
    bar,
    pct,
    label,
  );
  host.appendChild(root);
  return { root, segments, pct, label, target: "", timer: null };
}

function stopScramble(readout: Readout | undefined): void {
  if (readout?.timer != null) {
    clearInterval(readout.timer);
    readout.timer = null;
  }
}

function showLabel(readout: Readout, target: string): void {
  stopScramble(readout);
  readout.target = target;
  if (prefersReducedMotion()) {
    readout.label.textContent = target;
    return;
  }
  const start = performance.now();
  const tick = () => {
    const progress = (performance.now() - start) / SCRAMBLE_MS;
    readout.label.textContent = scrambleText(target, progress, Math.random);
    if (progress >= 1) stopScramble(readout);
  };
  readout.timer = setInterval(tick, SCRAMBLE_TICK_MS);
  tick();
}

/** Show, update, or (with `null`) remove the curtain's loading readout. */
export function setBootCurtainReadout(
  curtain: BootCurtain,
  readout: { label: string; fraction: number } | null,
): void {
  let current = readouts.get(curtain);
  if (!readout) {
    stopScramble(current);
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
  current.pct.textContent = `${String(Math.round(fraction * 100)).padStart(3, "0")}%`;
  if (readout.label !== current.target) showLabel(current, readout.label);
}
