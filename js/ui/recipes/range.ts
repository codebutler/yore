// Range recipe — v1's pixel-art slider chrome re-created in emotion (the v2 CSS
// model: only reset.css is global, so the slider look v1 got from the global
// `input[type=range]` rules must be baked into the v2 Range primitive).
//
// Faithful transcription of origin/main css/base.css lines ~196-251 (the
// `input[type="range"]` block + ::-webkit-slider-runnable-track /
// ::-moz-range-track + ::-webkit-slider-thumb / ::-moz-range-thumb +
// hover/active/disabled). Tokens resolved to the SAME rgb(var(--token)/α) v1
// used. Square thumb (no rounding), hard accent track fill; hover/active
// feedback on the thumb only.
//
//   element : appearance none ; bg transparent ; height 18px ; padding 0 ;
//             margin 0 4px ; vertical-align middle ; cursor pointer
//   track   : height 4px ; bg var(--bg-input) ; 1px solid rgb(var(--c-accent)/0.4)
//   thumb   : 10x14 ; bg rgb(var(--c-accent)/0.9) ; 1px solid rgb(var(--c-fg)/0.4) ;
//             webkit margin-top -6px (center on the 4px track) ; border-radius 0
//   :hover thumb  → bg rgb(var(--c-accent))
//   :active thumb → bg rgb(var(--c-accent)) ; cursor grabbing
//   :disabled     → opacity .45 ; cursor not-allowed
import type { StyleObject } from "../types.ts";

const TRACK: StyleObject = {
  height: "4px",
  background: "var(--bg-input)",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  boxSizing: "border-box",
};

// The thumb base (WebKit needs the negative margin-top to center on the 4px
// track; Firefox centers automatically). Both get the square accent look.
const THUMB_BASE: StyleObject = {
  width: "10px",
  height: "14px",
  background: "rgb(var(--c-accent) / 0.9)",
  border: "1px solid rgb(var(--c-fg) / 0.4)",
  borderRadius: "0",
  cursor: "var(--cursor-pointer)",
};

export const rangeStyle: StyleObject = {
  appearance: "none",
  WebkitAppearance: "none",
  background: "transparent",
  cursor: "var(--cursor-pointer)",
  height: "18px",
  padding: "0",
  margin: "0 4px",
  verticalAlign: "middle",
  // Track.
  "&::-webkit-slider-runnable-track": { ...TRACK },
  "&::-moz-range-track": { ...TRACK },
  // Thumb (WebKit's needs the appearance reset + the centering margin).
  "&::-webkit-slider-thumb": {
    WebkitAppearance: "none",
    appearance: "none",
    marginTop: "-6px",
    ...THUMB_BASE,
  },
  "&::-moz-range-thumb": { ...THUMB_BASE },
  // Hover/active feedback on the thumb only (v1's exact behavior).
  "&:hover::-webkit-slider-thumb": { background: "rgb(var(--c-accent))" },
  "&:hover::-moz-range-thumb": { background: "rgb(var(--c-accent))" },
  "&:active::-webkit-slider-thumb": { background: "rgb(var(--c-accent))", cursor: "var(--cursor-grabbing)" },
  "&:active::-moz-range-thumb": { background: "rgb(var(--c-accent))", cursor: "var(--cursor-grabbing)" },
  "&:focus": { outline: "none" },
  "&:disabled": { opacity: "0.45", cursor: "var(--cursor-not-allowed)" },
};
