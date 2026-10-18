/** Measurements shared by the DOM and Skia code-editor projections. */
export const CODE_EDITOR_PRESENTATION = {
  fontSize: 13,
  transparentFontSize: 12,
  lineHeight: 1.5,
  contentInsetX: 14,
  transparentInsetX: 6,
  contentInsetY: 12,
  commandInsetY: 3,
  transparentCommandInsetY: 2,
  foldGutterWidth: 18,
  markerGutterWidth: 16,
  lineNumberDigitWidth: 8,
  lineNumberPadding: 18,
  lineNumberOpacity: 0.5,
  gutterAccentMix: 0.06,
  gutterBorderOpacity: 0.16,
} as const;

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
