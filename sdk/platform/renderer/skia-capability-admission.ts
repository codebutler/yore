import type { PaintRecipe, RenderSnapshot, WidgetId, WidgetKind } from "./types.ts";
import { validateCanvasSurfaceState } from "./canvas-surface-contract.ts";

export type SkiaUnsupportedDomainKind =
  | "canvas"
  | "rich-text-editor"
  | "code-editor"
  | "media-player";

export type SkiaRequiredCapability =
  | "canvas-surface"
  | "rich-text-surface"
  | "code-editor-surface"
  | "media-player-surface"
  | "terminal-surface"
  | "date-field-editing"
  | "time-field-editing";

export type SkiaCapabilityOwner =
  | "native-renderer:canvas"
  | "native-editor:rich-text"
  | "native-editor:code"
  | "native-runtime:media"
  | "native-runtime:terminal"
  | "shared-editor:structured-input";

export type SkiaAdmissionPhase = "initial-snapshot" | "inserted-subtree";

export interface SkiaAdmissionIssue {
  readonly type: "unsupported-renderer-capability";
  readonly renderer: "skia";
  readonly phase: SkiaAdmissionPhase;
  readonly widget: {
    readonly id: WidgetId;
    readonly kind: SkiaUnsupportedDomainKind | "text-field";
  };
  readonly operation: { readonly type: "realize-widget"; readonly kind: WidgetKind };
  readonly required: SkiaRequiredCapability;
  readonly owner: SkiaCapabilityOwner;
}

export type SkiaAdmissionResult =
  | { readonly type: "admitted-for-current-checks" }
  | { readonly type: "rejected"; readonly issue: SkiaAdmissionIssue };

interface UnsupportedDomainRequirement {
  readonly required: SkiaRequiredCapability;
  readonly owner: SkiaCapabilityOwner;
}

const UNSUPPORTED_DOMAIN_REQUIREMENTS = {
  canvas: { required: "canvas-surface", owner: "native-renderer:canvas" },
  "rich-text-editor": {
    required: "rich-text-surface",
    owner: "native-editor:rich-text",
  },
  "code-editor": { required: "code-editor-surface", owner: "native-editor:code" },
  "media-player": { required: "media-player-surface", owner: "native-runtime:media" },
} as const satisfies Record<SkiaUnsupportedDomainKind, UnsupportedDomainRequirement>;

function unsupportedRequirement(
  kind: WidgetKind,
): (UnsupportedDomainRequirement & { readonly kind: SkiaUnsupportedDomainKind }) | null {
  if (!Object.prototype.hasOwnProperty.call(UNSUPPORTED_DOMAIN_REQUIREMENTS, kind)) return null;
  const unsupportedKind = kind as SkiaUnsupportedDomainKind;
  return { kind: unsupportedKind, ...UNSUPPORTED_DOMAIN_REQUIREMENTS[unsupportedKind] };
}

/** Pure, deterministic DFS admission. Success covers only the checks in this module. */
export function admitSkiaSnapshots(
  snapshots: readonly RenderSnapshot[],
  phase: SkiaAdmissionPhase,
  videoMedia = false,
): SkiaAdmissionResult {
  const visit = (snapshot: RenderSnapshot): SkiaAdmissionIssue | null => {
    const canvas = snapshot.state.content.canvasSurface;
    const canvasBytes = (canvas?.width ?? 0) * (canvas?.height ?? 0) * 4;
    let validCanvasState = true;
    if (snapshot.kind === "canvas" && canvas)
      try {
        validateCanvasSurfaceState(canvas);
      } catch {
        validCanvasState = false;
      }
    if (
      snapshot.kind === "canvas" &&
      (!validCanvasState ||
        !canvas ||
        // An unclaimed canvas (the toolkit claims a mode lazily) draws nothing
        // until it claims one, so it is admitted.
        // A worker surface is admitted here; the host provider resolves its
        // transfer mode (browser OffscreenCanvas or native GPU) and refuses
        // an unsupported mode explicitly at transfer time.
        (canvas.profile !== "unclaimed" &&
          canvas.profile !== "mirror" &&
          canvas.profile !== "worker" &&
          canvas.profile !== "blit" &&
          (canvas.profile !== "drawing" ||
            canvas.fixed !== true ||
            !Number.isInteger(canvas.width) ||
            !Number.isInteger(canvas.height) ||
            (canvas.width ?? 0) < 1 ||
            (canvas.height ?? 0) < 1 ||
            !Number.isSafeInteger(canvasBytes))))
    )
      return {
        type: "unsupported-renderer-capability",
        renderer: "skia",
        phase,
        widget: { id: snapshot.id, kind: "canvas" },
        operation: { type: "realize-widget", kind: "canvas" },
        required: "canvas-surface",
        owner: "native-renderer:canvas",
      };
    const editor = snapshot.state.content.codeEditor;
    const supportedEditor =
      (snapshot.kind === "code-editor" && !!editor) ||
      // The native document profiles (a word processor's page, a card's text
      // box). Their layout admits each presented document itself and refuses
      // what it cannot draw.
      (snapshot.kind === "rich-text-editor" &&
        (snapshot.state.content.richTextProfile === "word-processor" ||
          snapshot.state.content.richTextProfile === "text-box"));
    // An audio player has no picture: the renderer realizes its transport
    // over the host's audio media (skia-media.ts). Video needs an explicitly
    // bound host surface; native hosts without a decoder still refuse it.
    const supportedMedia =
      snapshot.kind === "media-player" &&
      (snapshot.state.content.mediaType === "audio" ||
        (snapshot.state.content.mediaType === "video" && videoMedia));
    // DOM delegates date/time segments to its native input. Skia's plain
    // editor cannot provide that behavior or its value semantics yet.
    if (
      snapshot.kind === "text-field" &&
      (snapshot.state.control.inputType === "date" || snapshot.state.control.inputType === "time")
    )
      return {
        type: "unsupported-renderer-capability",
        renderer: "skia",
        phase,
        widget: { id: snapshot.id, kind: "text-field" },
        operation: { type: "realize-widget", kind: "text-field" },
        required:
          snapshot.state.control.inputType === "date" ? "date-field-editing" : "time-field-editing",
        owner: "shared-editor:structured-input",
      };
    const requirement =
      snapshot.kind === "canvas" || supportedEditor || supportedMedia
        ? null
        : unsupportedRequirement(snapshot.kind);
    if (requirement) {
      const { required, owner } = requirement;
      return {
        type: "unsupported-renderer-capability",
        renderer: "skia",
        phase,
        widget: { id: snapshot.id, kind: requirement.kind },
        operation: { type: "realize-widget", kind: requirement.kind },
        required,
        owner,
      };
    }
    for (const child of snapshot.children) {
      const issue = visit(child);
      if (issue) return issue;
    }
    return null;
  };
  for (const snapshot of snapshots) {
    const issue = visit(snapshot);
    if (issue) return { type: "rejected", issue };
  }
  return { type: "admitted-for-current-checks" };
}

export class SkiaCapabilityAdmissionError extends Error {
  readonly code = "ERR_SKIA_CAPABILITY_UNSUPPORTED";

  constructor(readonly issue: SkiaAdmissionIssue) {
    super(
      `Skia rejected ${issue.phase} widget ${issue.widget.id} (${issue.widget.kind}): ` +
        `${issue.operation.type} requires ${issue.required}; owner ${issue.owner}`,
    );
    this.name = "SkiaCapabilityAdmissionError";
  }
}

export function requireSkiaSnapshots(
  snapshots: readonly RenderSnapshot[],
  phase: SkiaAdmissionPhase,
  videoMedia = false,
): void {
  const result = admitSkiaSnapshots(snapshots, phase, videoMedia);
  if (result.type === "rejected") throw new SkiaCapabilityAdmissionError(result.issue);
}

// ---------------------------------------------------------------------------
// Paint recipes, and degraded capabilities.
//
// Every paint recipe is realized in Skia or only restates structure Skia's
// layout already does: there is no third disposition, so a new recipe
// cannot be admitted as a plain box. Declaring it here is required by the
// type, and `skia-degradation.test.ts` holds each declaration to what style
// resolution actually draws and to the DOM stylesheet (a recipe the DOM
// styles is `realized`).
//
// What Skia does draw only incompletely is reported once, by name, instead
// of passing silently: today, a VectorCanvas text the shaper refused.

/** What Skia does with a paint recipe.
 *
 * - `realized`: Skia draws the recipe's look (its typed defaults in
 *   `widget-defaults.ts`, or the progress bar's own painter).
 * - `structural`: the recipe only names a structure Skia's layout and paint
 *   already give it (border-box sizing, an inherited foreground, absolute
 *   children placed in their parent); no stylesheet styles it.
 */
export type SkiaRecipeDisposition = "realized" | "structural";

export const SKIA_RECIPE_DISPOSITION = {
  plain: "structural",
  link: "realized", // typed defaults: color: inherit
  window: "realized", // typed defaults: box-sizing: border-box
  "list-row": "realized", // typed defaults: box-sizing: border-box
  "scroll-region": "structural", // positioned as layout state (Widget)
  "bare-input": "realized", // typed defaults: BARE_FIELD_DEFAULTS
  "desktop-icon": "structural", // no rules; the shell styles it with modifiers
  toolbar: "realized",
  "tool-button": "realized",
  button: "realized",
  "tint-button": "realized",
  "ghost-button": "realized",
  "data-table-header": "realized",
  "data-table-header-sortable": "realized",
  "segmented-bar": "realized",
  "segmented-item": "realized",
  "segmented-pill-bar": "realized",
  "segmented-pill-item": "realized",
  tabs: "realized",
  tab: "realized",
  "tabs-subtle": "realized",
  "tab-subtle": "realized",
  "tabs-connected": "realized",
  "tab-connected": "realized",
  "tab-panel": "realized",
  "tabs-connected-bottom": "realized",
  "tab-connected-bottom": "realized",
  "tab-panel-bottom": "realized",
  "status-bar": "realized",
  progress: "realized",
  "progress-chunky": "realized",
  input: "realized",
  select: "realized",
  listbox: "realized",
  "taskbar-start": "realized",
  throbber: "realized",
  "paper-window": "realized",
  "ruled-note": "realized",
  "empty-state": "realized",
  "icon-grid": "realized",
  "icon-grid-tile": "realized",
} as const satisfies Record<PaintRecipe, SkiaRecipeDisposition>;

/** The part of a widget's meaning Skia does not realize. */
export type SkiaMissingCapability =
  /** A VectorCanvas text shape the shaper refused: it is left out. */
  | "vector-text"
  /** A widget's text shadow could not be painted; the widget's other content remains. */
  | "text-shadow";

export type SkiaDiagnosisPhase = SkiaAdmissionPhase | "patch" | "paint";

export interface SkiaDegradation {
  readonly type: "degraded-renderer-capability";
  readonly renderer: "skia";
  readonly phase: SkiaDiagnosisPhase;
  readonly widget: { readonly id: WidgetId; readonly kind: WidgetKind };
  readonly missing: SkiaMissingCapability;
  readonly detail?: string;
}

const MISSING_TEXT: Record<SkiaMissingCapability, string> = {
  "vector-text": "Skia could not lay out one of its text shapes and leaves it out",
  "text-shadow": "Skia refused textShadow and leaves out the affected text",
};

export function formatSkiaDegradation(value: SkiaDegradation): string {
  return (
    `[skia-admission] widget ${value.widget.id} (${value.widget.kind}) uses text: ` +
    `${MISSING_TEXT[value.missing]} (missing ${value.missing}${value.detail ? `: ${value.detail}` : ""}). ` +
    `Reported once per renderer; later widgets with this gap are not.`
  );
}

/** A gap found while painting (a VectorCanvas text the shaper refused). */
export function skiaPaintDegradation(
  id: WidgetId,
  kind: WidgetKind,
  missing: SkiaMissingCapability,
  detail?: string,
): SkiaDegradation {
  return {
    type: "degraded-renderer-capability",
    renderer: "skia",
    phase: "paint",
    widget: { id, kind },
    missing,
    ...(detail ? { detail } : {}),
  };
}

export type SkiaDegradationSink = (value: SkiaDegradation) => void;

export const consoleSkiaDegradationSink: SkiaDegradationSink = (value) =>
  console.warn(formatSkiaDegradation(value));

/** Reports each gap once, naming the first widget that showed it, so a gap
 *  is loud without flooding the log. */
export class SkiaDegradationReporter {
  readonly #seen = new Set<string>();

  constructor(readonly sink: SkiaDegradationSink = consoleSkiaDegradationSink) {}

  report(values: readonly SkiaDegradation[]): void {
    for (const value of values) {
      if (this.#seen.has(value.missing)) continue;
      this.#seen.add(value.missing);
      this.sink(value);
    }
  }
}
