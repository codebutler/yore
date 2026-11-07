import { coreCodeFont, coreCodeSize } from "../font-assets.ts";
import type { MonoFontId } from "../mono-font-options.ts";

/** Measurements shared by the DOM and Skia code-editor projections. */
export const CODE_EDITOR_PRESENTATION = {
  // The text size and leading are `codeEditorType`'s: they follow the face.
  contentInsetX: 14,
  transparentInsetX: 6,
  contentInsetY: 12,
  commandInsetY: 3,
  transparentCommandInsetY: 2,
  foldGutterWidth: 18,
  markerGutterWidth: 16,
  lineNumberDigitWidth: 8,
  lineNumberPadding: 18,
  lineNumberInsetRight: 8,
  lineNumberOpacity: 0.5,
  gutterAccentMix: 0.06,
  gutterBorderOpacity: 0.16,
} as const;

type CodeLeading = number | { readonly unit: "px"; readonly value: number };

/** The type code text is set in, per face: a code editor's, and (`prompt`) a
 *  prompt or command line set into its host. An outline face keeps 13px
 *  (12px in a prompt) at 1.5 leading. Pixel faces use whole-pixel line
 *  pitches so every baseline lands on the same pixel alignment. */
const CODE_TYPE: Readonly<
  Record<
    MonoFontId,
    { readonly size: number; readonly pitch: CodeLeading; readonly promptPitch: CodeLeading }
  >
> = {
  spleen: { size: 16, pitch: { unit: "px", value: 24 }, promptPitch: { unit: "px", value: 20 } },
  departure: {
    size: 13,
    pitch: { unit: "px", value: 19 },
    promptPitch: { unit: "px", value: 17 },
  },
  iosevka: { size: 13, pitch: 1.5, promptPitch: 1.5 },
  krypton: { size: 13, pitch: 1.5, promptPitch: 1.5 },
};

/** The type code text is set in for the selected code face: a code
 *  editor and a code console's transcript (`transparent` false), or a prompt
 *  or command line set into its host (`transparent`). `lineHeight` is a
 *  multiple of the size, or whole pixels. */
export function codeEditorType(
  transparent: boolean,
  face: MonoFontId = coreCodeFont(),
): { readonly size: number; readonly lineHeight: CodeLeading } {
  const type = CODE_TYPE[face];
  const outline = typeof type.pitch === "number";
  const chosenSize = face === coreCodeFont() ? coreCodeSize() : null;
  const size = chosenSize ?? type.size;
  const leading = (value: CodeLeading): CodeLeading =>
    typeof value === "number"
      ? value
      : { unit: "px", value: Math.round((value.value / type.size) * size) };
  return {
    size: transparent && outline && chosenSize === null ? 12 : size,
    lineHeight: leading(transparent ? type.promptPitch : type.pitch),
  };
}

/** `codeEditorType`'s leading in pixels. */
export function codeEditorLinePitch(
  transparent: boolean,
  face: MonoFontId = coreCodeFont(),
): number {
  const { size, lineHeight } = codeEditorType(transparent, face);
  return typeof lineHeight === "number" ? size * lineHeight : lineHeight.value;
}

export function codeEditorInsets(
  transparent: boolean,
  commandLine: boolean,
): {
  x: number;
  y: number;
} {
  return {
    x: transparent
      ? CODE_EDITOR_PRESENTATION.transparentInsetX
      : CODE_EDITOR_PRESENTATION.contentInsetX,
    y: commandLine
      ? transparent
        ? CODE_EDITOR_PRESENTATION.transparentCommandInsetY
        : CODE_EDITOR_PRESENTATION.commandInsetY
      : CODE_EDITOR_PRESENTATION.contentInsetY,
  };
}

export interface CodeEditorGutterFeatures {
  readonly lineCount: number;
  readonly lineNumbers: boolean;
  readonly diagnostics: boolean;
  readonly folding: boolean;
  readonly breakpoints: boolean;
  readonly testMarks: boolean;
  readonly codeActions: boolean;
}

export function codeEditorLineNumberWidth(lineCount: number): number {
  return (
    String(lineCount).length * CODE_EDITOR_PRESENTATION.lineNumberDigitWidth +
    CODE_EDITOR_PRESENTATION.lineNumberPadding
  );
}

export function codeEditorGutterWidth(features: CodeEditorGutterFeatures): number {
  const marker = CODE_EDITOR_PRESENTATION.markerGutterWidth;
  return (
    (features.diagnostics ? marker : 0) +
    (features.folding ? CODE_EDITOR_PRESENTATION.foldGutterWidth : 0) +
    (features.breakpoints ? marker : 0) +
    (features.testMarks ? marker : 0) +
    (features.codeActions ? marker : 0) +
    (features.lineNumbers ? codeEditorLineNumberWidth(features.lineCount) : 0)
  );
}
