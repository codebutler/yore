// The DOM's look for the native check box, radio button and range input,
// generated from CHECK_CONTROL_DEFAULTS and SLIDER_DEFAULTS — the values the
// Skia painter draws the same controls from. These controls paint through
// UA pseudo-elements (a range's track and thumb, the check mark), which only
// a stylesheet can reach, so this is their realization; every value comes
// from the shared defaults.

import { CHECK_CONTROL_DEFAULTS as C } from "../check-control-defaults.ts";
import { ICON_ASSETS } from "../icon-assets.ts";
import { SLIDER_DEFAULTS as S } from "../slider-defaults.ts";
import { cssColor as color } from "./css-color.ts";

const accent = (opacity: number) => color({ token: "accent", opacity });
const fg = (opacity: number) => color({ token: "foreground", opacity });
const input = color({ token: "input" });
const cursor = (name: string) => `var(--cursor-${name})`;
const ring = (opacity: number) => `outline: 1px solid ${accent(opacity)}; outline-offset: 1px;`;
const checkMask = `url(../../../../../${ICON_ASSETS[C.checkIcon]}) center/contain no-repeat`;
// Centres the thumb on the track.
const thumbOffset = (S.trackHeight - S.thumbHeight) / 2 - S.borderWidth;
const box = `input[type="checkbox"], input[type="radio"]`;
const range = `input[type="range"]`;
const vertical = `${range}[data-yore-orientation="vertical"]`;

export const NATIVE_CONTROLS_CSS = `
${box} {
  appearance: none;
  -webkit-appearance: none;
  box-sizing: border-box;
  flex: 0 0 auto;
  width: ${C.size}px;
  height: ${C.size}px;
  margin: 0;
  vertical-align: ${C.lineAlign}em;
  display: inline-grid;
  place-content: center;
  border: 1px solid ${accent(C.borderOpacity)};
  background: ${input};
  cursor: ${cursor("pointer")};
}
input[type="radio"] { border-radius: ${C.size / 2}px; }
input[type="checkbox"]::before, input[type="radio"]::before {
  content: "";
  transform: scale(0);
  transition: transform ${C.markTransitionMs}ms ease-out;
}
@media (prefers-reduced-motion: reduce) {
  input[type="checkbox"]::before, input[type="radio"]::before { transition: none; }
}
input[type="checkbox"]::before {
  width: ${C.mark}px;
  height: ${C.mark}px;
  background-color: ${accent(1)};
  mask: ${checkMask};
  -webkit-mask: ${checkMask};
}
input[type="radio"]::before {
  width: ${C.radioDot}px;
  height: ${C.radioDot}px;
  border-radius: ${C.radioDot / 2}px;
  background: ${accent(1)};
}
input[type="checkbox"]:checked, input[type="radio"]:checked { border-color: ${accent(C.checkedBorderOpacity)}; }
input[type="checkbox"]:checked::before, input[type="radio"]:checked::before { transform: scale(1); }
input[type="checkbox"]:focus-visible, input[type="radio"]:focus-visible { ${ring(C.focusOpacity)} }
input[type="checkbox"]:disabled, input[type="radio"]:disabled { cursor: ${cursor("not-allowed")}; }
/* A checked disabled control stays visibly selected; only an unchecked one dims. */
input[type="checkbox"]:disabled:not(:checked), input[type="radio"]:disabled:not(:checked) {
  opacity: ${C.disabledOpacity};
}

${range} {
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
  cursor: ${cursor(S.cursor)};
  width: ${S.width}px;
  height: ${S.height}px;
  padding: 0;
  margin: 0 ${S.margin}px;
  vertical-align: middle;
}
${range}::-webkit-slider-runnable-track {
  height: ${S.trackHeight}px;
  background: ${input};
  border: ${S.borderWidth}px solid ${accent(S.trackBorderOpacity)};
  box-sizing: border-box;
}
${range}::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: ${S.thumbWidth}px;
  height: ${S.thumbHeight}px;
  background: ${accent(S.thumbOpacity)};
  border: ${S.borderWidth}px solid ${fg(S.thumbBorderOpacity)};
  margin-top: ${thumbOffset}px;
  cursor: ${cursor(S.thumbCursor)};
}
${range}::-moz-range-track {
  height: ${S.trackHeight}px;
  background: ${input};
  border: ${S.borderWidth}px solid ${accent(S.trackBorderOpacity)};
  box-sizing: border-box;
}
${range}::-moz-range-thumb {
  width: ${S.thumbWidth}px;
  height: ${S.thumbHeight}px;
  background: ${accent(S.thumbOpacity)};
  border: ${S.borderWidth}px solid ${fg(S.thumbBorderOpacity)};
  border-radius: 0;
  cursor: ${cursor(S.thumbCursor)};
}
${range}:hover::-webkit-slider-thumb { background: ${accent(S.thumbHoverOpacity)}; }
${range}:hover::-moz-range-thumb { background: ${accent(S.thumbHoverOpacity)}; }
${range}:active::-moz-range-thumb {
  background: ${accent(S.thumbHoverOpacity)};
  cursor: ${cursor(S.thumbActiveCursor)};
}
${range}:focus-visible::-moz-range-thumb { ${ring(S.focusOpacity)} }
${range}:active::-webkit-slider-thumb {
  background: ${accent(S.thumbHoverOpacity)};
  cursor: ${cursor(S.thumbActiveCursor)};
}
${range}:focus { outline: none; }
${range}:focus-visible::-webkit-slider-thumb { ${ring(S.focusOpacity)} }
${range}:disabled { opacity: ${S.disabledOpacity}; cursor: ${cursor(S.disabledCursor)}; }
/* Vertical: a native vertical control (vertical writing mode, min at the
   bottom), not a rotated horizontal one, so layout, hit testing, keys and the
   focus ring follow the real axis. The horizontal box, track and thumb are
   transposed. */
${vertical} {
  writing-mode: vertical-lr;
  direction: rtl;
  width: ${S.height}px;
  height: ${S.width}px;
  margin: ${S.margin}px 0;
}
${vertical}::-webkit-slider-runnable-track { width: ${S.trackHeight}px; height: auto; }
${vertical}::-moz-range-track { width: ${S.trackHeight}px; height: auto; }
${vertical}::-moz-range-thumb { width: ${S.thumbHeight}px; height: ${S.thumbWidth}px; }
${vertical}::-webkit-slider-thumb {
  width: ${S.thumbHeight}px;
  height: ${S.thumbWidth}px;
  margin-top: 0;
  margin-left: ${thumbOffset}px;
}
`;
