// The DOM's look for the native check box, radio button and range input,
// generated from CHECK_CONTROL_DEFAULTS and SLIDER_DEFAULTS — the values the
// Skia painter draws the same controls from. These controls paint through
// UA pseudo-elements (a range's track and thumb, the check mark), which only
// a stylesheet can reach, so this is their realization; every value comes
// from the shared defaults.

import { CHECK_CONTROL_DEFAULTS as C } from "../check-control-defaults.ts";
import { ICON_ASSETS } from "../icon-assets.ts";
import { SLIDER_DEFAULTS as S, sliderIntrinsicSize } from "../slider-defaults.ts";
import { domFontFamily } from "./dom-fonts.ts";
import { cssColor as color } from "./css-color.ts";

const accent = (opacity: number) => color({ token: "accent", opacity });
const fg = (opacity: number) => color({ token: "foreground", opacity });
const input = color({ token: "input" });
const cursor = (name: string) => `var(--cursor-${name})`;
const uiFont = domFontFamily("ui") ?? "sans-serif";
const checkMask = `url(../../../../../${ICON_ASSETS[C.checkIcon]}) center/contain no-repeat`;
// Centres the thumb on the track.
const thumbOffset = (S.trackHeight - S.thumbHeight) / 2 - S.borderWidth;
const CM = C.mobile;
const SM = S.mobile;
const mobileThumbOffset = (SM.trackHeight - SM.thumbHeight) / 2 - S.borderWidth;
const mobileScope = (selector: string) =>
  `html.mobile ${selector},\n:host-context(html.mobile) ${selector}`;
const box = `input[type="checkbox"], input[type="radio"]`;
const range = `input[type="range"]`;
const vertical = `${range}[data-yore-orientation="vertical"]`;

/** Marks a Slider's wrapper: it holds the marks layer and the native range,
 *  and takes the box the bare range used to have. */
export const SLIDER_WRAPPER_ATTRIBUTE = "data-yore-slider";
/** Marks the wrapper's marks layer (empty for a slider without marks). */
export const SLIDER_MARKS_ATTRIBUTE = "data-yore-slider-marks";
/** On a wrapper whose slider has marks: the layer draws the track (under
 *  the marks), and the native range shows only its thumb. */
export const SLIDER_MARKED_ATTRIBUTE = "data-yore-slider-marked";
/** On a wrapper whose horizontal slider has labelled marks: it grows the
 *  label row under the track. */
export const SLIDER_LABELLED_ATTRIBUTE = "data-yore-slider-labelled";
/** The track a marked slider's layer draws. */
export const SLIDER_TRACK_ATTRIBUTE = "data-yore-slider-track";
/** One mark in the layer; its value is the mark's tone. */
export const SLIDER_MARK_ATTRIBUTE = "data-yore-slider-mark";
/** One label in the layer. */
export const SLIDER_LABEL_ATTRIBUTE = "data-yore-slider-label";
/** A labelled slider's height: the track band and the label row, the same
 *  intrinsic size the Skia renderer lays out. */
export const SLIDER_LABELLED_HEIGHT = sliderIntrinsicSize("horizontal", [
  { value: 0, label: "0" },
]).height;
const MOBILE_SLIDER_LABELLED_HEIGHT = sliderIntrinsicSize(
  "horizontal",
  [{ value: 0, label: "0" }],
  true,
).height;
const wrapper = `[${SLIDER_WRAPPER_ATTRIBUTE}]`;
const wrapperVertical = `${wrapper}[data-yore-orientation="vertical"]`;
const wrapped = `${wrapper} > ${range}`;
const marksLayer = `${wrapper} > [${SLIDER_MARKS_ATTRIBUTE}]`;

export const NATIVE_CONTROLS_CSS = `
${box} {
  appearance: none;
  -webkit-appearance: none;
  box-sizing: border-box;
  flex: 0 0 auto;
  width: ${String(C.size)}px;
  height: ${String(C.size)}px;
  margin: 0;
  vertical-align: ${String(C.lineAlign)}em;
  display: inline-grid;
  place-content: center;
  border: 1px solid ${accent(C.borderOpacity)};
  background: ${input};
  cursor: ${cursor("pointer")};
}
input[type="radio"] { border-radius: ${String(C.size / 2)}px; }
input[type="checkbox"]::before, input[type="radio"]::before {
  content: "";
  transform: scale(0);
  transition: transform ${String(C.markTransitionMs)}ms ease-out;
}
@media (prefers-reduced-motion: reduce) {
  input[type="checkbox"]::before, input[type="radio"]::before { transition: none; }
}
input[type="checkbox"]::before {
  width: ${String(C.mark)}px;
  height: ${String(C.mark)}px;
  background-color: ${accent(1)};
  mask: ${checkMask};
  -webkit-mask: ${checkMask};
}
input[type="radio"]::before {
  width: ${String(C.radioDot)}px;
  height: ${String(C.radioDot)}px;
  border-radius: ${String(C.radioDot / 2)}px;
  background: ${accent(1)};
}
input[type="checkbox"]:checked, input[type="radio"]:checked { border-color: ${accent(C.checkedBorderOpacity)}; }
input[type="checkbox"]:checked::before, input[type="radio"]:checked::before { transform: scale(1); }
/* The focus ring is the control's (focus-ring.ts), drawn round the box and
   its caption from the widget's resolved paint, never the browser's. */
input[type="checkbox"]:focus, input[type="radio"]:focus { outline: none; }
input[type="checkbox"]:disabled, input[type="radio"]:disabled { cursor: ${cursor("not-allowed")}; }
/* A checked disabled control stays visibly selected; only an unchecked one dims. */
input[type="checkbox"]:disabled:not(:checked), input[type="radio"]:disabled:not(:checked) {
  opacity: ${String(C.disabledOpacity)};
}

${range} {
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
  cursor: ${cursor(S.cursor)};
  width: ${String(S.width)}px;
  height: ${String(S.height)}px;
  padding: 0;
  margin: 0 ${String(S.margin)}px;
  vertical-align: middle;
}
${range}::-webkit-slider-runnable-track {
  height: ${String(S.trackHeight)}px;
  background: ${input};
  border: ${String(S.borderWidth)}px solid ${accent(S.trackBorderOpacity)};
  box-sizing: border-box;
}
${range}::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: ${String(S.thumbWidth)}px;
  height: ${String(S.thumbHeight)}px;
  background: ${accent(S.thumbOpacity)};
  border: ${String(S.borderWidth)}px solid ${fg(S.thumbBorderOpacity)};
  margin-top: ${String(thumbOffset)}px;
  cursor: ${cursor(S.thumbCursor)};
}
${range}::-moz-range-track {
  height: ${String(S.trackHeight)}px;
  background: ${input};
  border: ${String(S.borderWidth)}px solid ${accent(S.trackBorderOpacity)};
  box-sizing: border-box;
}
${range}::-moz-range-thumb {
  width: ${String(S.thumbWidth)}px;
  height: ${String(S.thumbHeight)}px;
  background: ${accent(S.thumbOpacity)};
  border: ${String(S.borderWidth)}px solid ${fg(S.thumbBorderOpacity)};
  border-radius: 0;
  cursor: ${cursor(S.thumbCursor)};
}
${range}:hover::-webkit-slider-thumb { background: ${accent(S.thumbHoverOpacity)}; }
${range}:hover::-moz-range-thumb { background: ${accent(S.thumbHoverOpacity)}; }
${range}:active::-moz-range-thumb {
  background: ${accent(S.thumbHoverOpacity)};
  cursor: ${cursor(S.thumbActiveCursor)};
}
${range}:active::-webkit-slider-thumb {
  background: ${accent(S.thumbHoverOpacity)};
  cursor: ${cursor(S.thumbActiveCursor)};
}
${range}:focus { outline: none; }
${range}:disabled { opacity: ${String(S.disabledOpacity)}; cursor: ${cursor(S.disabledCursor)}; }
/* Vertical: a native vertical control (vertical writing mode, min at the
   bottom), not a rotated horizontal one, so layout, hit testing, keys and the
   focus ring follow the real axis. The horizontal box, track and thumb are
   transposed. */
${vertical} {
  writing-mode: vertical-lr;
  direction: rtl;
  width: ${String(S.height)}px;
  height: ${String(S.width)}px;
  margin: ${String(S.margin)}px 0;
}
${vertical}::-webkit-slider-runnable-track { width: ${String(S.trackHeight)}px; height: auto; }
${vertical}::-moz-range-track { width: ${String(S.trackHeight)}px; height: auto; }
${vertical}::-moz-range-thumb { width: ${String(S.thumbHeight)}px; height: ${String(S.thumbWidth)}px; }
${vertical}::-webkit-slider-thumb {
  width: ${String(S.thumbHeight)}px;
  height: ${String(S.thumbWidth)}px;
  margin-top: 0;
  margin-left: ${String(thumbOffset)}px;
}
/* A Slider widget's range sits in a wrapper that takes the bare range's box
   (size, margin, line alignment); the range fills it as a flex item. The
   range inherits the wrapper's specified width only so the wrapper's minimum
   in a crowded row is what the bare range's was: its px width, or nothing
   for a percentage (a range is compressible). Its used size is the flex
   item's. */
${wrapper} {
  display: inline-flex;
  box-sizing: border-box;
  cursor: ${cursor(S.cursor)};
  width: ${String(S.width)}px;
  height: ${String(S.height)}px;
  margin: 0 ${String(S.margin)}px;
  vertical-align: middle;
}
${wrapperVertical} {
  width: ${String(S.height)}px;
  height: ${String(S.width)}px;
  margin: ${String(S.margin)}px 0;
}
${wrapped} {
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  width: inherit;
  height: auto;
  margin: 0;
  /* The widget's cursor is written on the wrapper. */
  cursor: inherit;
}
${wrapped}:disabled { cursor: ${cursor(S.disabledCursor)}; }
/* The layer lies under the range as a flex item pulled back over by its own
   width, so the wrapper needs no positioning of its own (a positioned
   wrapper would take a widget's left/top offsets the bare range ignored). */
${marksLayer} {
  position: relative;
  flex: 0 0 100%;
  margin-right: -100%;
  align-self: stretch;
  pointer-events: none;
}
${marksLayer}:empty { display: none; }
${wrapper}:has(> ${range}:disabled) > [${SLIDER_MARKS_ATTRIBUTE}] { opacity: ${String(S.disabledOpacity)}; }
/* Marked: the range paints above the layer and only its thumb shows; the
   layer's track sits where the native one was (sliderGeometry). */
${wrapper}[${SLIDER_MARKED_ATTRIBUTE}] > ${range} { position: relative; }
${wrapper}[${SLIDER_MARKED_ATTRIBUTE}] > ${range}::-webkit-slider-runnable-track {
  background: transparent;
  border-color: transparent;
}
${wrapper}[${SLIDER_MARKED_ATTRIBUTE}] > ${range}::-moz-range-track {
  background: transparent;
  border-color: transparent;
}
${wrapper}[${SLIDER_LABELLED_ATTRIBUTE}] { height: ${String(SLIDER_LABELLED_HEIGHT)}px; }
${wrapper}[${SLIDER_LABELLED_ATTRIBUTE}] > ${range} {
  flex: 1 1 0;
  align-self: flex-start;
  height: ${String(S.height)}px;
}
${marksLayer} > * { position: absolute; box-sizing: border-box; }
${marksLayer} > [${SLIDER_TRACK_ATTRIBUTE}] {
  background: ${input};
  border: ${String(S.borderWidth)}px solid ${accent(S.trackBorderOpacity)};
}
${marksLayer} > [${SLIDER_MARK_ATTRIBUTE}="solid"] { background: ${fg(S.markOpacity)}; }
${marksLayer} > [${SLIDER_MARK_ATTRIBUTE}="hollow"] { border: 1px solid ${fg(S.hollowOpacity)}; }
${marksLayer} > [${SLIDER_MARK_ATTRIBUTE}="hatched"] > svg {
  display: block;
  stroke: ${fg(S.hatchOpacity)};
  stroke-width: 1px;
  shape-rendering: crispEdges;
}
${marksLayer} > [${SLIDER_LABEL_ATTRIBUTE}] {
  white-space: nowrap;
  font-family: ${uiFont};
  font-size: ${String(S.labelSize)}px;
  line-height: ${String(Math.ceil(S.labelSize * 1.25))}px;
  color: ${fg(S.markOpacity)};
}
/* Phone/touch native controls: larger check/radio boxes and touch-sized slider thumbs. */
${mobileScope('input[type="checkbox"]')},
${mobileScope('input[type="radio"]')} {
  width: ${String(CM.size)}px;
  height: ${String(CM.size)}px;
}
${mobileScope('input[type="radio"]')} { border-radius: ${String(CM.size / 2)}px; }
${mobileScope('input[type="checkbox"]::before')} {
  width: ${String(CM.mark)}px;
  height: ${String(CM.mark)}px;
}
${mobileScope('input[type="radio"]::before')} {
  width: ${String(CM.radioDot)}px;
  height: ${String(CM.radioDot)}px;
  border-radius: ${String(CM.radioDot / 2)}px;
}
${mobileScope(range)} { height: ${String(SM.height)}px; }
${mobileScope(`${range}::-webkit-slider-runnable-track`)} { height: ${String(SM.trackHeight)}px; }
${mobileScope(`${range}::-moz-range-track`)} { height: ${String(SM.trackHeight)}px; }
${mobileScope(`${range}::-webkit-slider-thumb`)} {
  width: ${String(SM.thumbWidth)}px;
  height: ${String(SM.thumbHeight)}px;
  margin-top: ${String(mobileThumbOffset)}px;
}
${mobileScope(`${range}::-moz-range-thumb`)} {
  width: ${String(SM.thumbWidth)}px;
  height: ${String(SM.thumbHeight)}px;
}
${mobileScope(vertical)} { width: ${String(SM.height)}px; }
${mobileScope(`${vertical}::-webkit-slider-runnable-track`)} { width: ${String(SM.trackHeight)}px; height: auto; }
${mobileScope(`${vertical}::-moz-range-track`)} { width: ${String(SM.trackHeight)}px; height: auto; }
${mobileScope(`${vertical}::-moz-range-thumb`)} {
  width: ${String(SM.thumbHeight)}px;
  height: ${String(SM.thumbWidth)}px;
}
${mobileScope(`${vertical}::-webkit-slider-thumb`)} {
  width: ${String(SM.thumbHeight)}px;
  height: ${String(SM.thumbWidth)}px;
  margin-top: 0;
  margin-left: ${String(mobileThumbOffset)}px;
}
${mobileScope(wrapper)} { height: ${String(SM.height)}px; }
${mobileScope(wrapperVertical)} { width: ${String(SM.height)}px; height: ${String(S.width)}px; }
${mobileScope(`${wrapper}[${SLIDER_LABELLED_ATTRIBUTE}]`)} { height: ${String(MOBILE_SLIDER_LABELLED_HEIGHT)}px; }
${mobileScope(`${wrapper}[${SLIDER_LABELLED_ATTRIBUTE}] > ${range}`)} { height: ${String(SM.height)}px; }
`;
