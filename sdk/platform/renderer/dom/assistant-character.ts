// DOM-private realization of the retained assistant character capability.
// Same mouth path as origin/main. Drawn as SVG because a 2d canvas overlay
// is dropped by html-in-canvas on this branch (`drawElementImage` does not
// see those writes).

import { invalidateHostedDescendant } from "./compositor.ts";
import type { AssistantCharacterState } from "../types.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const MOUTH_W = 23;
const MOUTH_H = 13;

const CHARACTER_CSS = `
:host { display:block; width:64px; height:64px; }
.face {
  position:relative; width:64px; height:64px;
  transform-origin:50% 90%;
}
.character {
  width:64px; height:64px;
  background-color:rgb(var(--c-fg));
  mask:url(img/icons/noun-project/robot.svg) center/contain no-repeat;
  -webkit-mask:url(img/icons/noun-project/robot.svg) center/contain no-repeat;
  cursor:var(--cursor-pointer);
}
.face.asleep .character, .face.asleep svg.mouth { opacity:.55; }
.zzz {
  display:none; position:absolute; left:46px; top:2px;
  font-family:'VT323',monospace; font-size:13px; letter-spacing:.1em;
  color:rgb(var(--c-fg) / .8); pointer-events:none;
}
.face.asleep .zzz { display:block; }
svg.mouth {
  position:absolute; left:20px; top:22px; width:23px; height:13px;
  overflow:visible; pointer-events:none;
}
svg.mouth path {
  fill:var(--bg-window);
  stroke:rgb(var(--c-accent));
  stroke-width:1;
}
@media (prefers-reduced-motion:no-preference) {
  .face.is-nod { animation:butler-nod .7s ease-in-out; }
  .face.is-shake { animation:butler-shake .7s ease-in-out; }
  .face.is-wave { animation:butler-wave 1.2s ease-in-out; }
  .face.is-celebrate { animation:butler-celebrate 1.4s ease-in-out; }
  .face.is-sad { animation:butler-sad 1.4s ease-in-out; }
  .face.is-surprised { animation:butler-surprised .9s ease-out; }
  .face.is-confused { animation:butler-confused 1.1s ease-in-out; }
  .face.is-think { animation:butler-think 1.6s ease-in-out; }
  .face.is-listen { animation:butler-listen 1.2s ease-in-out; }
  .face.is-process { animation:butler-process 1.6s ease-in-out; }
  .face.is-announce { animation:butler-announce .9s ease-in-out; }
  .face.is-magic { animation:butler-celebrate 1.2s ease-in-out; }
  .face.is-blink { animation:butler-process .6s ease-in-out; }
  .face.is-idle { animation:butler-process 1.2s ease-in-out; }
  .face.is-show { animation:butler-show .7s ease-out; }
  .face.is-hide { animation:butler-hide .7s ease-in; }
  .face.is-gesture-left { animation:butler-gesture-left .9s ease-in-out; }
  .face.is-gesture-right { animation:butler-gesture-right .9s ease-in-out; }
  .face.is-gesture-up { animation:butler-gesture-up .9s ease-in-out; }
  .face.is-gesture-down { animation:butler-gesture-down .9s ease-in-out; }
}
@keyframes butler-nod { 0%,100% { transform:translateY(0); } 35% { transform:translateY(4px) scaleY(.96); } 70% { transform:translateY(-1px); } }
@keyframes butler-shake { 0%,100% { transform:rotate(0); } 20% { transform:rotate(-8deg); } 50% { transform:rotate(8deg); } 80% { transform:rotate(-5deg); } }
@keyframes butler-wave { 0%,100% { transform:rotate(0); } 20% { transform:rotate(-9deg); } 40% { transform:rotate(7deg); } 60% { transform:rotate(-7deg); } 80% { transform:rotate(5deg); } }
@keyframes butler-celebrate { 0%,100% { transform:translateY(0) scale(1); } 25% { transform:translateY(-8px) scale(1.04); } 50% { transform:translateY(0) scale(1); } 75% { transform:translateY(-5px) scale(1.03); } }
@keyframes butler-sad { 0% { transform:translateY(0) rotate(0); } 100% { transform:translateY(4px) rotate(-3deg); filter:saturate(.7); } }
@keyframes butler-surprised { 0% { transform:scale(1); } 30% { transform:scale(1.12) translateY(-3px); } 100% { transform:scale(1); } }
@keyframes butler-confused { 0%,100% { transform:rotate(0); } 25% { transform:rotate(6deg); } 50% { transform:rotate(-6deg); } 75% { transform:rotate(3deg); } }
@keyframes butler-think { 0%,100% { transform:rotate(0); } 40%,70% { transform:rotate(-7deg); } }
@keyframes butler-listen { 0%,100% { transform:rotate(0); } 50% { transform:rotate(7deg) translateY(-1px); } }
@keyframes butler-process { 0%,100% { transform:scale(1); opacity:1; } 50% { transform:scale(.97); opacity:.8; } }
@keyframes butler-announce { 0%,100% { transform:translateY(0); } 50% { transform:translateY(-4px) scale(1.03); } }
@keyframes butler-show { 0% { transform:scale(.4); opacity:0; } 100% { transform:scale(1); opacity:1; } }
@keyframes butler-hide { 0% { transform:scale(1); opacity:1; } 100% { transform:scale(.4); opacity:0; } }
@keyframes butler-gesture-left { 0%,100% { transform:translateX(0) rotate(0); } 50% { transform:translateX(-6px) rotate(-6deg); } }
@keyframes butler-gesture-right { 0%,100% { transform:translateX(0) rotate(0); } 50% { transform:translateX(6px) rotate(6deg); } }
@keyframes butler-gesture-up { 0%,100% { transform:translateY(0); } 50% { transform:translateY(-7px) scale(1.03); } }
@keyframes butler-gesture-down { 0%,100% { transform:translateY(0); } 50% { transform:translateY(5px) scaleY(.95); } }
`;

export class AssistantCharacterSurface {
  readonly #host: HTMLElement;
  readonly #face: HTMLDivElement;
  readonly #lip: SVGPathElement;
  #gestureClass: string | null = null;
  #gestureRevision = -1;
  #waveform: readonly number[] | null = null;
  #frame = 0;

  constructor(host: HTMLElement, initial: AssistantCharacterState) {
    this.#host = host;
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CHARACTER_CSS;
    this.#face = document.createElement("div");
    this.#face.className = "face";
    const character = document.createElement("div");
    character.className = "character";
    const mouth = document.createElementNS(SVG_NS, "svg");
    mouth.setAttribute("class", "mouth");
    mouth.setAttribute("viewBox", `0 0 ${MOUTH_W} ${MOUTH_H}`);
    mouth.setAttribute("width", String(MOUTH_W));
    mouth.setAttribute("height", String(MOUTH_H));
    this.#lip = document.createElementNS(SVG_NS, "path");
    mouth.append(this.#lip);
    const zzz = document.createElement("div");
    zzz.className = "zzz";
    zzz.textContent = "zZz";
    this.#face.append(character, mouth, zzz);
    root.append(style, this.#face);
    this.update(initial);
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#draw(this.#waveform);
    });
  }

  update(state: AssistantCharacterState): void {
    this.#waveform = state.waveform;
    this.#face.classList.toggle("asleep", state.asleep);
    if (state.gestureRevision !== this.#gestureRevision) {
      this.#gestureRevision = state.gestureRevision;
      if (this.#gestureClass) this.#face.classList.remove(this.#gestureClass);
      this.#gestureClass = state.gesture ? `is-${state.gesture}` : null;
      if (this.#gestureClass) {
        void this.#face.offsetWidth;
        this.#face.classList.add(this.#gestureClass);
      }
    }
    this.#draw(state.waveform);
  }

  dispose(): void {
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  #draw(data: readonly number[] | null): void {
    const width = MOUTH_W;
    const height = MOUTH_H;
    const cy = height / 2;
    const minHalf = 0.8;
    const maxHalf = height / 2;
    const columns = 28;
    const count = data?.length ?? 0;
    let d = "";
    const top: string[] = [];
    const bottom: string[] = [];
    for (let column = 0; column <= columns; column++) {
      const t = column / columns;
      let envelope = 0;
      if (data && count) {
        const start = Math.floor(t * (count - 1));
        const end = Math.min(count - 1, Math.floor((t + 1 / columns) * (count - 1)));
        for (let index = start; index <= end; index++) {
          envelope = Math.max(envelope, Math.abs(data[index] - 128) / 128);
        }
      }
      const open = 1 - Math.exp(-envelope / 0.26);
      const taper = Math.min(1, Math.min(t, 1 - t) / 0.12);
      const half = minHalf + (maxHalf - minHalf) * open * taper;
      const x = t * width;
      top.push(`${x.toFixed(2)} ${(cy - half).toFixed(2)}`);
      bottom.push(`${x.toFixed(2)} ${(cy + half).toFixed(2)}`);
    }
    d = `M${top[0]}`;
    for (let index = 1; index < top.length; index++) d += `L${top[index]}`;
    for (let index = bottom.length - 1; index >= 0; index--) d += `L${bottom[index]}`;
    d += "Z";
    this.#lip.setAttribute("d", d);
    const computed = getComputedStyle(this.#host);
    const fill = computed.getPropertyValue("--bg-window").trim() || "#f2f6fa";
    const accent = computed.getPropertyValue("--c-accent").trim();
    this.#lip.setAttribute("fill", fill);
    this.#lip.setAttribute("stroke", accent ? `rgb(${accent})` : "rgb(40 70 140)");
    invalidateHostedDescendant(this.#host);
  }
}
