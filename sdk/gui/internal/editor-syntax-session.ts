import { EditorSyntax } from "./editor-syntax.ts";
import { EditorSyntaxTask } from "./editor-syntax-task.ts";
import { EditorLexicalPrefix } from "./editor-lexical-prefix.ts";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";
import type { TextRangeState } from "../../platform/renderer/types.ts";

interface Owner {
  changed(): void;
  retire(promise: Promise<void>): void;
}

// Keep small editing operations immediate. Larger sources belong to the worker;
// this threshold is deliberately well below the measured 20,000-line parse.
const INLINE_SOURCE_LIMIT = 16 * 1024;

/** Document/language identity guards the worker result. Pending syntax is never
 * mistaken for current lexical knowledge by bracket matching or auto-pairing. */
export class EditorSyntaxSession {
  readonly #syntax = new EditorSyntax();
  readonly #lexical = new EditorLexicalPrefix();
  #task: EditorSyntaxTask | null = null;
  #request: { text: string; language: CodeEditorLanguage } | null = null;
  #failure: { error: unknown } | null = null;
  #display: {
    text: string;
    language: CodeEditorLanguage;
    ranges: readonly TextRangeState[];
  } | null = null;
  #disposed = false;
  pending = false;
  revision = 0;

  constructor(private readonly owner?: Owner) {}

  map(map: (offset: number, association?: -1 | 1) => number, before: string, after: string): void {
    this.#lexical.map(before, after);
    const display = this.#display;
    if (!display) return;
    if (display.text !== before) {
      // A preedit snapshot addresses displayed text, not the committed buffer.
      this.#display = null;
      return;
    }
    this.#display = {
      ...display,
      text: after,
      ranges: display.ranges.flatMap((range) => {
        const start = map(range.start, 1),
          end = map(range.end, -1);
        return end > start ? [{ ...range, start, end }] : [];
      }),
    };
    this.revision++;
  }

  ranges(text: string, language: CodeEditorLanguage) {
    if (this.#disposed) throw new Error("Editor syntax session is disposed");
    const owner = this.owner;
    if (!owner || language === null || text.length <= INLINE_SOURCE_LIMIT) {
      if (this.#request) {
        this.#request = null;
        this.#task?.cancel(new DOMException("Inline syntax superseded worker", "AbortError"));
        this.#failure = null;
        this.pending = false;
      }
      const ranges = this.#syntax.ranges(text, language);
      this.#lexical.accept(text, language, this.#syntax.snapshot(text, language));
      this.#display = { text, language, ranges };
      return ranges;
    }
    if (this.#request?.text !== text || this.#request.language !== language) {
      const request = (this.#request = { text, language });
      this.pending = true;
      this.#failure = null;
      this.#task ??= new EditorSyntaxTask();
      const settled = this.#task.run(text, language).then(
        (snapshot) => {
          if (this.#disposed || this.#request !== request) return;
          this.#syntax.accept(text, language, snapshot);
          this.#lexical.accept(text, language, snapshot);
          this.#display = { text, language, ranges: snapshot.ranges };
          this.pending = false;
          this.revision++;
          owner.changed();
        },
        (error: unknown) => {
          if (this.#disposed || this.#request !== request) return;
          this.pending = false;
          this.#failure = { error };
          this.revision++;
          owner.changed();
        },
      );
      // A host callback failure belongs to the same awaited owner, not an
      // unhandled rejection detached from desktop teardown.
      void settled.catch((error: unknown) => {
        // Preserve the original callback failure identity for its retirement owner.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        owner.retire(Promise.reject(error));
      });
    }
    if (this.#failure) throw this.#failure.error;
    if (!this.pending) {
      const ranges = this.#syntax.ranges(text, language);
      this.#display = { text, language, ranges };
      return ranges;
    }
    // These ranges were explicitly mapped through current buffer changes. They
    // are provisional paint only, never lexical evidence for editing commands.
    return this.#display?.text === text && this.#display.language === language
      ? this.#display.ranges
      : [];
  }

  literalAt(text: string, language: CodeEditorLanguage, offset: number): boolean {
    this.ranges(text, language);
    if (!this.pending) return this.#syntax.literalAt(text, language, offset);
    return language === "wren" ? (this.#lexical.literalAt(text, offset) ?? true) : true;
  }

  commentAt(text: string, language: CodeEditorLanguage, offset: number) {
    if (language === "wren") return "slash" as const;
    this.ranges(text, language);
    return this.pending ? null : this.#syntax.commentAt(text, language, offset);
  }

  move(text: string, language: CodeEditorLanguage, offset: number, direction: -1 | 1) {
    this.ranges(text, language);
    return this.pending ? null : this.#syntax.move(text, language, offset, direction);
  }

  parentSelection(text: string, language: CodeEditorLanguage, anchor: number, focus: number) {
    this.ranges(text, language);
    return this.pending ? null : this.#syntax.parentSelection(text, language, anchor, focus);
  }

  brackets(text: string, language: CodeEditorLanguage, offset: number, navigation = false) {
    this.ranges(text, language);
    return this.pending ? [] : this.#syntax.brackets(text, language, offset, navigation);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#request = null;
    this.pending = false;
    if (this.#task) {
      const owner = this.owner;
      if (!owner) throw new Error("Editor syntax worker has no asynchronous owner");
      owner.retire(this.#task.dispose());
    }
  }
}
