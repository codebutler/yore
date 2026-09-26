// Initial-size policy for mountWindow — which of the manifest's two sizing
// vocabularies applies, and whether the desktop grid rounds it.
//
// A window can be authored in FRAME terms (`width`/`height` — the outer
// rectangle, chrome included) or in CONTENT terms (`contentWidth`/
// `contentHeight` — the body's content box, chrome excluded). The two are
// mutually exclusive: an app that knows the exact picture it must show
// (an emulator framebuffer, a designed form's client area) states the
// content box and lets the window system measure its own chrome, instead of
// hand-adding a titlebar/border allowance that silently rots when the chrome
// metrics change (compact/utility titlebars, mobile, a theme).
//
// Pure so the policy is unit-testable; the caller does the DOM work.

export interface WindowSizeInput {
  width?: number | null;
  height?: number | null;
  contentWidth?: number | null;
  contentHeight?: number | null;
  aspectBody?: string;
  exactInitialSize?: boolean;
}

export interface WindowSizePlan {
  /** Frame dimensions to write directly, already grid-rounded when applicable. */
  readonly frame: { width?: number; height?: number } | null;
  /** Exact body content box to realize through the window system's own measurement. */
  readonly content: { width: number; height: number } | null;
  /** Nothing was authored — the caller may apply its default-size fallback. */
  readonly defaultFallback: boolean;
}

const sized = (value: number | null | undefined): value is number =>
  value != null && Number.isFinite(value);

export function planInitialWindowSize(
  input: WindowSizeInput,
  snap: (value: number) => number,
): WindowSizePlan {
  const hasContentWidth = sized(input.contentWidth);
  const hasContentHeight = sized(input.contentHeight);
  if (hasContentWidth !== hasContentHeight) {
    throw new Error(
      "mountWindow: contentWidth and contentHeight must be given together (the window system sizes both axes in one measurement)",
    );
  }
  if (hasContentWidth && (sized(input.width) || sized(input.height))) {
    throw new Error(
      "mountWindow: pass either width/height (frame) or contentWidth/contentHeight (body), not both",
    );
  }
  if (hasContentWidth && hasContentHeight) {
    // Never grid-rounded: the point is an exact content box, and the frame
    // around it is whatever the measured chrome makes it. `exactInitialSize`
    // exists for the same reason one level out (a pixel stage whose frame
    // includes non-grid chrome), so content sizing implies it.
    return {
      frame: null,
      content: { width: input.contentWidth as number, height: input.contentHeight as number },
      defaultFallback: false,
    };
  }
  const exact = !!input.aspectBody || !!input.exactInitialSize;
  const snapSize = exact ? (value: number) => value : snap;
  if (!sized(input.width) && !sized(input.height))
    return { frame: null, content: null, defaultFallback: true };
  return {
    frame: {
      ...(sized(input.width) ? { width: snapSize(input.width) } : {}),
      ...(sized(input.height) ? { height: snapSize(input.height) } : {}),
    },
    content: null,
    defaultFallback: false,
  };
}
