// The DOM realization of a Slider's marks and labels. The native range draws
// the thumb; a marked slider's track, marks and labels are drawn in the
// wrapper's marks layer from the shared geometry (`slider-scale.ts`,
// `slider-defaults.ts`) — the same functions the Skia painter draws from —
// so the thumb, the hit test and the marks agree on both renderers. Labels
// are measured here and placed by the shared `placeSliderLabels`.
//
// A slider with no marks keeps the layer empty (hidden by the stylesheet)
// and observes nothing: it renders exactly as the bare range did.

import type { ControlState, Rect } from "../types.ts";
import { sliderGeometry, type SliderOrientation } from "../slider-defaults.ts";
import {
  placeSliderLabels,
  sliderHatchLine,
  sliderMarkBox,
  sliderMarkGeometry,
  sliderMarksLabelled,
  sliderTrackBand,
  sliderTrackPieces,
} from "../slider-scale.ts";
import {
  SLIDER_LABELLED_ATTRIBUTE,
  SLIDER_LABEL_ATTRIBUTE,
  SLIDER_MARKED_ATTRIBUTE,
  SLIDER_MARK_ATTRIBUTE,
  SLIDER_TRACK_ATTRIBUTE,
} from "./native-controls-css.ts";

const SVG = "http://www.w3.org/2000/svg";

/** One wrapper's marks: kept so a resize can redraw it. */
interface MarksState {
  control: Readonly<ControlState>;
  observer: ResizeObserver | null;
  width: number;
  height: number;
}

const states = new WeakMap<HTMLElement, MarksState>();

function box(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function place(element: HTMLElement | SVGElement, rect: Rect): void {
  element.style.left = `${String(rect.left)}px`;
  element.style.top = `${String(rect.top)}px`;
  element.style.width = `${String(rect.width)}px`;
  element.style.height = `${String(rect.height)}px`;
}

/** A hatched mark: one dim diagonal across the gap it breaks in the track,
 *  at the pixel positions the Skia painter draws it. */
function hatch(width: number, height: number): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${String(width)} ${String(height)}`);
  const { x1, y1, x2, y2 } = sliderHatchLine(box(0, 0, width, height));
  const line = document.createElementNS(SVG, "line");
  line.setAttribute("x1", String(x1));
  line.setAttribute("y1", String(y1));
  line.setAttribute("x2", String(x2));
  line.setAttribute("y2", String(y2));
  svg.append(line);
  return svg;
}

function draw(wrapper: HTMLElement, layer: HTMLElement, state: MarksState): void {
  const { control } = state;
  const marks = control.marks ?? [];
  const orientation: SliderOrientation = control.orientation ?? "horizontal";
  const min = control.min ?? 0;
  const max = control.max ?? 100;
  const scale = control.scale ?? [];
  // Layout size, not the visual one: a window's reveal transform must not
  // scale the geometry.
  const width = wrapper.offsetWidth;
  const height = wrapper.offsetHeight;
  state.width = width;
  state.height = height;
  layer.replaceChildren();
  if (width <= 0 || height <= 0) return;
  const rect = box(0, 0, width, height);
  const range = { min, max };
  const { track } = sliderGeometry(rect, { ...range, value: min }, orientation, scale, marks);
  const placed = sliderMarkGeometry(rect, range, scale, marks, orientation);
  const band = sliderTrackBand(rect, orientation === "horizontal" && sliderMarksLabelled(marks));
  // The track, broken under each hatched mark.
  for (const piece of sliderTrackPieces(track, band, placed, orientation)) {
    const trackElement = document.createElement("span");
    trackElement.setAttribute(SLIDER_TRACK_ATTRIBUTE, "");
    place(trackElement, piece);
    layer.append(trackElement);
  }
  for (const mark of placed) {
    const markBox = sliderMarkBox(band, mark, orientation);
    if (!markBox) continue;
    const element = document.createElement("span");
    element.setAttribute(SLIDER_MARK_ATTRIBUTE, mark.tone);
    place(element, markBox);
    if (mark.tone === "hatched") element.append(hatch(markBox.width, markBox.height));
    layer.append(element);
  }
  // Labels: measured in the label face, then placed (and thinned) by the
  // shared rule. Each is measured once, in the marks' order.
  const measured: HTMLElement[] = [];
  for (const mark of placed) {
    if (!mark.label) continue;
    const label = document.createElement("span");
    label.setAttribute(SLIDER_LABEL_ATTRIBUTE, "");
    label.textContent = mark.label;
    layer.append(label);
    measured.push(label);
  }
  if (measured.length === 0) return;
  const widths = measured.map((label) => label.getBoundingClientRect().width);
  const scaleX = wrapper.getBoundingClientRect().width / width || 1;
  let next = 0;
  const kept = placeSliderLabels(rect, placed, orientation, () => (widths[next++] ?? 0) / scaleX);
  for (const label of measured) label.remove();
  for (const placedLabel of kept) {
    const label = document.createElement("span");
    label.setAttribute(SLIDER_LABEL_ATTRIBUTE, "");
    label.textContent = placedLabel.text;
    label.style.left = `${String(placedLabel.left)}px`;
    label.style.top = `${String(placedLabel.top)}px`;
    layer.append(label);
  }
}

/** Draw (or clear) a slider's marks for its current control state. Called
 *  when the marks, scale, range or orientation change. */
export function projectSliderMarks(
  wrapper: HTMLElement,
  layer: HTMLElement,
  control: Readonly<ControlState>,
): void {
  const marks = control.marks ?? [];
  const existing = states.get(wrapper);
  if (marks.length === 0) {
    existing?.observer?.disconnect();
    states.delete(wrapper);
    wrapper.removeAttribute(SLIDER_MARKED_ATTRIBUTE);
    wrapper.removeAttribute(SLIDER_LABELLED_ATTRIBUTE);
    layer.replaceChildren();
    return;
  }
  wrapper.setAttribute(SLIDER_MARKED_ATTRIBUTE, "");
  const labelled =
    (control.orientation ?? "horizontal") === "horizontal" && sliderMarksLabelled(marks);
  if (labelled) wrapper.setAttribute(SLIDER_LABELLED_ATTRIBUTE, "");
  else wrapper.removeAttribute(SLIDER_LABELLED_ATTRIBUTE);
  const state: MarksState = existing ?? { control, observer: null, width: -1, height: -1 };
  state.control = control;
  if (!state.observer && typeof ResizeObserver !== "undefined") {
    state.observer = new ResizeObserver(() => {
      if (wrapper.offsetWidth === state.width && wrapper.offsetHeight === state.height) return;
      draw(wrapper, layer, state);
    });
    state.observer.observe(wrapper);
  }
  states.set(wrapper, state);
  draw(wrapper, layer, state);
}

/** Stop observing a retired slider's size. */
export function releaseSliderMarks(wrapper: HTMLElement): void {
  states.get(wrapper)?.observer?.disconnect();
  states.delete(wrapper);
}
