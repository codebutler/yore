import type { RenderSnapshot, WidgetId, WidgetKind } from "./types.ts";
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
  | "pdf-pages"
  | "pdf-thumbnails"
  | "wasm4-console"
  | "sheet"
  | "slide"
  | "vector-canvas";

export type SkiaRequiredCapability =
  | "assistant-character-surface"
  | "canvas-surface"
  | "rich-text-surface"
  | "code-editor-surface"
  | "media-player-surface"
  | "web-content-surface"
  | "engine-surface"
  | "terminal-surface"
  | "flash-surface"
  | "pdf-viewer-surface"
  | "wasm4-surface"
  | "sheet-surface"
  | "slide-surface"
  | "vector-canvas-surface";

export type SkiaCapabilityOwner =
  | "native-renderer:assistant-character"
  | "native-renderer:canvas"
  | "native-editor:rich-text"
  | "native-editor:code"
  | "native-runtime:media"
  | "native-runtime:web-content"
  | "native-runtime:engine"
  | "native-runtime:terminal"
  | "native-runtime:flash"
  | "native-runtime:pdf"
  | "native-runtime:wasm4"
  | "native-editor:sheet"
  | "native-editor:slide"
  | "native-editor:vector-canvas";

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
  "pdf-pages": { required: "pdf-viewer-surface", owner: "native-runtime:pdf" },
  "pdf-thumbnails": { required: "pdf-viewer-surface", owner: "native-runtime:pdf" },
  "wasm4-console": { required: "wasm4-surface", owner: "native-runtime:wasm4" },
  sheet: { required: "sheet-surface", owner: "native-editor:sheet" },
  slide: { required: "slide-surface", owner: "native-editor:slide" },
  "vector-canvas": {
    required: "vector-canvas-surface",
    owner: "native-editor:vector-canvas",
  },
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
      // The native document profile is a word processor's. Its layout admits
      // each presented document itself and refuses what it cannot draw.
      (snapshot.kind === "rich-text-editor" &&
        snapshot.state.content.richTextProfile === "word-processor");
    const requirement =
      snapshot.kind === "canvas" || supportedEditor ? null : unsupportedRequirement(snapshot.kind);
    if (requirement)
      return {
        type: "unsupported-renderer-capability",
        renderer: "skia",
        phase,
        widget: { id: snapshot.id, kind: requirement.kind },
        operation: { type: "realize-widget", kind: requirement.kind },
        required: requirement.required,
        owner: requirement.owner,
      };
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
