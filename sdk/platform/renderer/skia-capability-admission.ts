import type { PaintRecipe, RenderPatch, RenderSnapshot, WidgetId, WidgetKind } from "./types.ts";
import { validateCanvasSurfaceState } from "./canvas-surface-contract.ts";

export type SkiaUnsupportedDomainKind =
  | "assistant-character"
  | "canvas"
  | "rich-text-editor"
  | "code-editor"
  | "media-player"
  | "web-view"
  | "engine-surface"
  | "terminal-surface"
  | "flash-console"
  | "wasm4-console"
  | "sheet"
  | "slide"
  | "slide-object"
  | "slide-paint-layer";

export type SkiaRequiredCapability =
  | "assistant-character-surface"
  | "canvas-surface"
  | "rich-text-surface"
  | "code-editor-surface"
  | "media-player-surface"
  | "camera-surface"
  | "web-content-surface"
  | "engine-surface"
  | "terminal-surface"
  | "flash-surface"
  | "wasm4-surface"
  | "sheet-surface"
  | "slide-surface";

export type SkiaCapabilityOwner =
  | "native-renderer:assistant-character"
  | "native-renderer:canvas"
  | "native-editor:rich-text"
  | "native-editor:code"
  | "native-runtime:media"
  | "native-runtime:camera"
  | "native-runtime:web-content"
  | "native-runtime:engine"
  | "native-runtime:terminal"
  | "native-runtime:flash"
  | "native-runtime:wasm4"
  | "native-editor:sheet"
  | "native-editor:slide";

export type SkiaAdmissionPhase = "initial-snapshot" | "inserted-subtree";

export interface SkiaAdmissionIssue {
  readonly type: "unsupported-renderer-capability";
  readonly renderer: "skia";
  readonly phase: SkiaAdmissionPhase;
  readonly widget: { readonly id: WidgetId; readonly kind: SkiaUnsupportedDomainKind };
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

/** A camera's picture is a media player the renderer feeds from a camera
 *  (CameraSource); naming the camera says which capability is missing. */
const CAMERA_REQUIREMENT: UnsupportedDomainRequirement = {
  required: "camera-surface",
  owner: "native-runtime:camera",
};

const UNSUPPORTED_DOMAIN_REQUIREMENTS = {
  "assistant-character": {
    required: "assistant-character-surface",
    owner: "native-renderer:assistant-character",
  },
  canvas: { required: "canvas-surface", owner: "native-renderer:canvas" },
  "rich-text-editor": {
    required: "rich-text-surface",
    owner: "native-editor:rich-text",
  },
  "code-editor": { required: "code-editor-surface", owner: "native-editor:code" },
  "media-player": { required: "media-player-surface", owner: "native-runtime:media" },
  "web-view": { required: "web-content-surface", owner: "native-runtime:web-content" },
  "engine-surface": { required: "engine-surface", owner: "native-runtime:engine" },
  "terminal-surface": { required: "terminal-surface", owner: "native-runtime:terminal" },
  "flash-console": { required: "flash-surface", owner: "native-runtime:flash" },
  "wasm4-console": { required: "wasm4-surface", owner: "native-runtime:wasm4" },
  sheet: { required: "sheet-surface", owner: "native-editor:sheet" },
  slide: { required: "slide-surface", owner: "native-editor:slide" },
  // Slide's author view: Skia admitted these and never painted them, so the
  // card's objects were invisible with no error (renderer-boundary audit A2).
  "slide-object": { required: "slide-surface", owner: "native-editor:slide" },
  "slide-paint-layer": { required: "slide-surface", owner: "native-editor:slide" },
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
        // A worker surface is admitted here; the transfer itself refuses,
        // visibly, a worker that needs an OffscreenCanvas or a host without
        // a GPU surface provider.
        (canvas.profile !== "unclaimed" &&
          canvas.profile !== "mirror" &&
          canvas.profile !== "worker" &&
          (canvas.profile !== "skia" ||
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
      // The native document profile is a word processor's. Its layout admits
      // each presented document itself and refuses what it cannot draw.
      (snapshot.kind === "rich-text-editor" &&
        snapshot.state.content.richTextProfile === "word-processor");
    const requirement =
      snapshot.kind === "canvas" || supportedEditor ? null : unsupportedRequirement(snapshot.kind);
    if (requirement) {
      const { required, owner } =
        requirement.kind === "media-player" && snapshot.state.content.cameraSource === true
          ? CAMERA_REQUIREMENT
          : requirement;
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
): void {
  const result = admitSkiaSnapshots(snapshots, phase);
  if (result.type === "rejected") throw new SkiaCapabilityAdmissionError(result.issue);
}

// ---------------------------------------------------------------------------
// Degraded capabilities: admitted, drawn, but missing part of their meaning.
//
// Admission above refuses what Skia cannot draw at all. The cases below Skia
// does draw, only incompletely: a recipe whose look exists only as DOM CSS
// paints as a plain box, a Link opens nothing, a FieldGroup never submits.
// Refusing them would refuse whole windows (admission is per window, and the
// native desktop's own chrome and first-boot sticky use these recipes), so
// each is reported once, by name, instead of passing silently
// (renderer-boundary audit C1, C2, B5, B6).

/** What Skia does with a paint recipe.
 *
 * - `realized`: Skia draws the recipe's look (its typed defaults in
 *   `widget-defaults.ts`, or the progress bar's own painter).
 * - `structural`: the recipe's DOM CSS only restates what Skia's layout and
 *   paint already do: border-box sizing (scene-layout's default; content-box
 *   only when asked), an inherited foreground, absolute children placed in
 *   their parent. Nothing is lost.
 * - `unrealized`: the look lives only in DOM CSS; Skia draws a plain box.
 */
export type SkiaRecipeDisposition = "realized" | "structural" | "unrealized";

export const SKIA_RECIPE_DISPOSITION = {
  plain: "structural",
  link: "structural", // color: inherit
  window: "structural", // box-sizing: border-box
  "list-row": "structural", // box-sizing: border-box
  "scroll-region": "structural", // positioned as layout state (Widget)
  "bare-input": "realized", // the base sheet's form-control look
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
  "status-bar": "realized",
  progress: "realized",
  "progress-chunky": "realized",
  input: "realized",
  select: "realized",
  listbox: "unrealized",
  "taskbar-start": "unrealized",
  throbber: "unrealized",
  "paper-window": "unrealized",
  "ruled-note": "unrealized",
  "empty-state": "unrealized",
  "card-table-scene": "unrealized",
  "card-table-felt": "unrealized",
  "card-pile": "unrealized",
  "card-pile-clear": "unrealized",
  "icon-grid": "unrealized",
  "icon-grid-tile": "unrealized",
  "playing-card": "unrealized",
  "playing-card-back": "unrealized",
  "card-status": "unrealized",
  "lcd-device-shell": "unrealized",
  "lcd-bezel": "unrealized",
  "lcd-glow": "unrealized",
  "lcd-button": "unrealized",
  "lcd-brand": "unrealized",
} as const satisfies Record<PaintRecipe, SkiaRecipeDisposition>;

/** The part of a widget's meaning Skia does not realize. */
export type SkiaMissingCapability =
  /** The recipe's look: the widget paints as a plain box. */
  | "recipe-paint"
  /** A Link's activation: pressing it opens nothing. */
  | "link-activation"
  /** A FieldGroup's submit: Enter in its fields raises no onSubmit. */
  | "form-submit"
  /** A VectorCanvas text shape the shaper refused: it is left out. */
  | "vector-text";

export type SkiaDiagnosisPhase = SkiaAdmissionPhase | "patch" | "paint";

export interface SkiaDegradation {
  readonly type: "degraded-renderer-capability";
  readonly renderer: "skia";
  readonly phase: SkiaDiagnosisPhase;
  readonly widget: { readonly id: WidgetId; readonly kind: WidgetKind };
  readonly missing: SkiaMissingCapability;
  /** The unrealized recipe, for `recipe-paint`. */
  readonly recipe?: PaintRecipe;
}

function degradation(
  phase: SkiaDiagnosisPhase,
  id: WidgetId,
  kind: WidgetKind,
  missing: SkiaMissingCapability,
  recipe?: PaintRecipe,
): SkiaDegradation {
  return {
    type: "degraded-renderer-capability",
    renderer: "skia",
    phase,
    widget: { id, kind },
    missing,
    ...(recipe === undefined ? {} : { recipe }),
  };
}

function recipeGap(
  phase: SkiaDiagnosisPhase,
  id: WidgetId,
  kind: WidgetKind,
  recipe: PaintRecipe | undefined,
): SkiaDegradation | null {
  return recipe !== undefined && SKIA_RECIPE_DISPOSITION[recipe] === "unrealized"
    ? degradation(phase, id, kind, "recipe-paint", recipe)
    : null;
}

/** Pure, deterministic DFS: every degraded capability in the snapshots, in order. */
export function diagnoseSkiaSnapshots(
  snapshots: readonly RenderSnapshot[],
  phase: SkiaAdmissionPhase,
): SkiaDegradation[] {
  const found: SkiaDegradation[] = [];
  const visit = (snapshot: RenderSnapshot): void => {
    const { id, kind, state } = snapshot;
    const recipe = recipeGap(phase, id, kind, state.paint.recipe);
    if (recipe) found.push(recipe);
    if (kind === "link" && state.content.externalHref !== undefined)
      found.push(degradation(phase, id, kind, "link-activation"));
    if (kind === "form" && state.interactions.submit === true)
      found.push(degradation(phase, id, kind, "form-submit"));
    for (const child of snapshot.children) visit(child);
  };
  for (const snapshot of snapshots) visit(snapshot);
  return found;
}

/** The degraded capabilities a batch of patches introduces on existing
 *  widgets. Inserted subtrees are `diagnoseSkiaSnapshots`'s. */
export function diagnoseSkiaPatches(
  patches: readonly RenderPatch[],
  kindOf: (id: WidgetId) => WidgetKind | undefined,
): SkiaDegradation[] {
  const found: SkiaDegradation[] = [];
  for (const patch of patches) {
    if (patch.type === "children") continue;
    const kind = kindOf(patch.id);
    if (kind === undefined) continue;
    if (patch.type === "paint") {
      const recipe = recipeGap("patch", patch.id, kind, patch.changes.recipe);
      if (recipe) found.push(recipe);
    } else if (
      patch.type === "content" &&
      kind === "link" &&
      patch.changes.externalHref !== undefined
    )
      found.push(degradation("patch", patch.id, kind, "link-activation"));
    else if (patch.type === "interactions" && kind === "form" && patch.changes.submit === true)
      found.push(degradation("patch", patch.id, kind, "form-submit"));
  }
  return found;
}

const MISSING_TEXT: Record<SkiaMissingCapability, string> = {
  "recipe-paint": "Skia has no paint for this recipe and draws a plain box",
  "link-activation": "Skia has no link activation, so pressing it opens nothing",
  "form-submit": "Skia has no form submit, so Enter in its fields raises no onSubmit",
  "vector-text": "Skia could not lay out one of its text shapes and leaves it out",
};

export function formatSkiaDegradation(value: SkiaDegradation): string {
  const what =
    value.missing === "recipe-paint"
      ? `paint recipe "${value.recipe}"`
      : value.missing === "link-activation"
        ? "link"
        : value.missing === "form-submit"
          ? "submit handler"
          : "text";
  return (
    `[skia-admission] widget ${value.widget.id} (${value.widget.kind}) uses ${what}: ` +
    `${MISSING_TEXT[value.missing]} (missing ${value.missing}). ` +
    `Reported once per renderer; later widgets with this gap are not.`
  );
}

/** A gap found while painting (a VectorCanvas text the shaper refused). */
export function skiaPaintDegradation(
  id: WidgetId,
  kind: WidgetKind,
  missing: SkiaMissingCapability,
): SkiaDegradation {
  return degradation("paint", id, kind, missing);
}

export type SkiaDegradationSink = (value: SkiaDegradation) => void;

export const consoleSkiaDegradationSink: SkiaDegradationSink = (value) =>
  console.warn(formatSkiaDegradation(value));

/** Reports each gap (a recipe, a link, a form submit) once, naming the first
 *  widget that showed it, so a gap is loud without flooding the log. */
export class SkiaDegradationReporter {
  readonly #seen = new Set<string>();

  constructor(readonly sink: SkiaDegradationSink = consoleSkiaDegradationSink) {}

  report(values: readonly SkiaDegradation[]): void {
    for (const value of values) {
      const key = `${value.missing}:${value.recipe ?? ""}`;
      if (this.#seen.has(key)) continue;
      this.#seen.add(key);
      this.sink(value);
    }
  }
}
