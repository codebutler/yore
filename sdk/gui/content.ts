// content.ts — the toolkit's Content widgets, a Wren module of their own
// ("gui/content") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Editors, documents and media: `CodeEditor`, `RichTextEditor`, `Console`, `MarkdownView`, `WebView`, `PdfPages`, `AudioPlayer`, `VideoPlayer`, `Preview`… — the Toolbox's Content group.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/content" for CodeEditor
 * var code = CodeEditor.new().language("wren").doc("System.print(1)")
 * ```
 *
 * @example
 * ```ts
 * import { CodeEditor } from "../../sdk/gui/toolkit.ts";
 * const code = new CodeEditor().language("wren").doc("System.print(1)");
 * ```
 *
 * @wren-service
 */
export { CodeEditor } from "./internal/widgets/code-editor.ts";
export { Preview, type PreviewContent } from "./internal/widgets/preview.ts";
export {
  Console,
  type ConsoleEntry,
  type ConsoleEntryKind,
  type ConsoleSubmission,
  type ConsoleOptions,
  type ConsolePrompt,
} from "./internal/widgets/console.ts";
export {
  MarkdownView,
  type DocumentLook,
  type DocumentLookOverrides,
  type DocumentResource,
} from "./internal/widgets/markdown-view.ts";
export {
  RichTextEditor,
  type RichTextContextMenuRequest,
  type RichTextEmbedGeometry,
  type RichTextKeyPolicyRule,
  type RichTextPastePolicy,
} from "./internal/widgets/rich-text-editor.ts";
export { WebView, type WebViewMessage, type WebViewSandbox } from "./internal/widgets/web-view.ts";
export { MediaControls } from "./internal/widgets/media-controls.ts";
export { MediaPlayer } from "./internal/widgets/media-player.ts";
export { AudioPlayer } from "./internal/widgets/audio-player.ts";
export { VideoPlayer } from "./internal/widgets/video-player.ts";
export {
  PdfPages,
  type PdfDocumentInfo,
  type PdfFindMatch,
  type PdfFindResults,
  type PdfFit,
  type PdfLoadError,
  type PdfOutlineEntry,
  type PdfPasswordRequest,
  type PdfPageSize,
} from "./internal/widgets/pdf-pages.ts";
export {
  Slide,
  type SlideBackground,
  type SlideCard,
  type SlideDocument,
  type SlideLayer,
  type SlideMode,
  type SlideObject,
  type SlidePlayLink,
  type SlidePlayNavigation,
  type SlideTextRun,
} from "./internal/widgets/slide.ts";
export type {
  CodeEditorBounds,
  CodeEditorCollaborationId,
  CodeEditorCompletionMember,
  CodeEditorCompletionScope,
  CodeEditorCompletionSymbol,
  CodeEditorCompletionType,
  CodeEditorContextCompletion,
  CodeEditorContextOption,
  CodeEditorDataTip,
  CodeEditorDiagnostic,
  CodeEditorFoldRange,
  CodeEditorHighlight,
  CodeEditorHistory,
  CodeEditorHistoryStep,
  CodeEditorHover,
  CodeEditorInlayHint,
  CodeEditorLanguage,
  CodeEditorSelection,
  CodeEditorSelectionRange,
  CodeEditorSemanticModifier,
  CodeEditorSemanticToken,
  CodeEditorSemanticType,
  CodeEditorSignature,
  CodeEditorSignatureHelp,
  CodeEditorSignatureParameter,
  CodeEditorTestMark,
  CodeEditorTextEdit,
  RichTextEmbedClick,
  RichTextEmbedInfo,
  RichTextFormatCommand,
  RichTextFormatState,
  RichTextInputSample,
  RichTextLinkInfo,
  RichTextPasteSample,
  RichTextPasteVerdict,
  RichTextProfile,
  RichTextRange,
  RichTextSelection,
} from "../platform/renderer/types.ts";

export { RichTextFailure } from "./internal/rich-text-failure.ts";
export type {
  RichTextDocumentSnapshot,
  RichTextHistory,
  RichTextHistoryStep,
  RichTextTreeNode,
} from "../platform/renderer/rich-text-contract.ts";
