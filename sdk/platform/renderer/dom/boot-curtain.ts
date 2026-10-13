// Renderer-owned realization of the full-screen boot curtain.

import { clearBootReadout, updateBootReadout } from "./boot-progress.js";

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
  elements.delete(curtain);
  element.classList.add("closing");
  setTimeout(() => element.remove(), 220);
}

/** Show, update, or (with `null`) remove the curtain's loading readout. */
export function setBootCurtainReadout(
  curtain: BootCurtain,
  readout: { label: string; fraction: number } | null,
): void {
  const host = elements.get(curtain);
  if (!host) return;
  if (readout) updateBootReadout(host, readout);
  else clearBootReadout(host);
}
