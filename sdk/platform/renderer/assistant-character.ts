// DOM-private realization of the retained assistant character capability.
// The silhouette is a CSS-masked 64×64 div (html-in-canvas sizes that
// correctly). The mouth is an inline SVG path — canvas 2d writes are
// invisible under hosts, and a dpr-scaled face canvas crops the robot.

import { invalidateHostedDescendant } from "../compositor.ts";
import type { AssistantCharacterState } from "./types.ts";

const MOUTH_W = 23;
const MOUTH_H = 13;
const MOUTH_COLUMNS = 28;
const IDLE_HALF = 3.3;

const CHARACTER_CSS = `
:host { display:block; width:64px; height:64px; overflow:hidden; }
.face {
  position:relative; width:64px; height:64px;
  transform-origin:50% 90%;
}
.character {
  --mouth-rx:10px;
  --mouth-ry:3.3px;
  --mouth-x:32px;
  --mouth-y:29px;
  width:64px; height:64px;
  background-color:rgb(var(--c-fg));
  --mouth-hole:radial-gradient(ellipse var(--mouth-rx) var(--mouth-ry) at var(--mouth-x) var(--mouth-y),#000 99%,transparent 100%);
  mask-image:var(--mouth-hole),url(img/icons/noun-project/robot.svg);
  mask-size:64px 64px,contain;
  mask-position:0 0,center;
  mask-repeat:no-repeat,no-repeat;
  mask-composite:subtract;
  -webkit-mask-image:url(img/icons/noun-project/robot.svg),var(--mouth-hole);
  -webkit-mask-size:contain,64px 64px;
  -webkit-mask-position:center,0 0;
  -webkit-mask-repeat:no-repeat,no-repeat;
  -webkit-mask-composite:source-out;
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
  overflow:visible; pointer-events:none; z-index:1;
}
svg.mouth path {
  fill:var(--bg-window);
  stroke:color-mix(in srgb, rgb(var(--c-fg)) 45%, var(--bg-window));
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

/** Hole + lip colors for the Bender mouth. The lip is a mix of the
 *  silhouette (`--c-fg`) and the cutout (`--bg-window`) so it still reads
 *  when dark-mode `--c-accent` is nearly the same as `--c-fg`. */
export function assistantMouthColors(vars: {
  readonly bgWindow: string;
  readonly fg: string;
  readonly accent: string;
}): { fill: string; stroke: string } {
  const fill = vars.bgWindow.trim() || "#f2f6fa";
  const fg = vars.fg.trim();
  if (fg) return { fill, stroke: `color-mix(in srgb, rgb(${fg}) 45%, ${fill})` };
  const accent = vars.accent.trim();
  return { fill, stroke: accent ? `rgb(${accent})` : "rgb(40 70 140)" };
}

export function waveformIsSilent(data: readonly number[] | null): boolean {
  if (!data?.length) return true;
  for (const sample of data) {
    if (Math.abs(sample - 128) >= 6) return false;
  }
  return true;
}

/** Per-column half-height of the mouth in CSS pixels. `data === null` is
 *  idle (closed slit). A silent non-null buffer means "speaking but the
 *  analyser is not running" — chatter so the mouth still talks. */
export function assistantMouthColumnHalves(
  data: readonly number[] | null,
  options: { height?: number; columns?: number; minHalf?: number; nowMs?: number } = {},
): number[] {
  const height = options.height ?? MOUTH_H;
  const columns = options.columns ?? MOUTH_COLUMNS;
  const minHalf = options.minHalf ?? IDLE_HALF;
  const maxHalf = height / 2;
  const nowMs = options.nowMs ?? 0;
  const chatter = data !== null && waveformIsSilent(data);
  const halves: number[] = [];
  for (let column = 0; column <= columns; column++) {
    const t = column / columns;
    let envelope = 0;
    if (chatter) {
      envelope = 0.22 + 0.7 * Math.abs(Math.sin(nowMs / 45 + t * Math.PI * 3));
    } else if (data?.length) {
      const at = t * (data.length - 1);
      const lo = Math.floor(at);
      const hi = Math.min(data.length - 1, lo + 1);
      const frac = at - lo;
      const sample = data[lo] * (1 - frac) + data[hi] * frac;
      envelope = Math.abs(sample - 128) / 128;
    }
    const open = 1 - Math.exp(-envelope / 0.26);
    const taper = Math.min(1, Math.min(t, 1 - t) / 0.12);
    halves.push(minHalf + (maxHalf - minHalf) * open * taper);
  }
  return halves;
}

export function assistantMouthPathD(
  halves: readonly number[],
  width: number,
  height: number,
): string {
  const cy = height / 2;
  const last = halves.length - 1;
  const point = (index: number, sign: 1 | -1) =>
    `${((index / last) * width).toFixed(2)} ${(cy + sign * halves[index]).toFixed(2)}`;
  let d = `M${point(0, -1)}`;
  for (let index = 1; index <= last; index++) d += `L${point(index, -1)}`;
  for (let index = last; index >= 0; index--) d += `L${point(index, 1)}`;
  return `${d}Z`;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export class AssistantCharacterSurface {
  readonly #host: HTMLElement;
  readonly #face: HTMLDivElement;
  readonly #character: HTMLDivElement;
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
    this.#character = document.createElement("div");
    this.#character.className = "character";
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
    this.#face.append(this.#character, mouth, zzz);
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
    const halves = assistantMouthColumnHalves(data, {
      height: MOUTH_H,
      minHalf: IDLE_HALF,
      nowMs: globalThis.performance?.now?.() ?? 0,
    });
    const computed = getComputedStyle(this.#host);
    const colors = assistantMouthColors({
      bgWindow: computed.getPropertyValue("--bg-window"),
      fg: computed.getPropertyValue("--c-fg"),
      accent: computed.getPropertyValue("--c-accent"),
    });
    this.#lip.setAttribute("d", assistantMouthPathD(halves, MOUTH_W, MOUTH_H));
    this.#lip.setAttribute("fill", colors.fill);
    this.#lip.setAttribute("stroke", colors.stroke);
    this.#lip.setAttribute("stroke-width", "1");
    const peak = halves.reduce((max, half) => Math.max(max, half), IDLE_HALF);
    this.#character.style.setProperty("--mouth-ry", `${peak.toFixed(2)}px`);
    this.#character.style.setProperty("--mouth-rx", `${(9 + peak * 0.35).toFixed(2)}px`);
    invalidateHostedDescendant(this.#host);
  }
}
