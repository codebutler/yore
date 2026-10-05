import { EditorSyntax } from "./editor-syntax.ts";
import { EditorSyntaxTask } from "./editor-syntax-task.ts";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";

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
  #task: EditorSyntaxTask | null = null;
  #request: { text: string; language: CodeEditorLanguage } | null = null;
  #failure: { error: unknown } | null = null;
  #disposed = false;
  pending = false;
  revision = 0;

  constructor(private readonly owner?: Owner) {}

  ranges(text: string, language: CodeEditorLanguage) {
    if (this.#disposed) throw new Error("Editor syntax session is disposed");
    if (!this.owner || language === null || text.length <= INLINE_SOURCE_LIMIT) {
      if (this.#request) {
        this.#request = null;
        this.#task?.cancel(new DOMException("Inline syntax superseded worker", "AbortError"));
        this.#failure = null;
        this.pending = false;
      }
      return this.#syntax.ranges(text, language);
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
          this.pending = false;
          this.revision++;
          this.owner!.changed();
        },
        (error) => {
          if (this.#disposed || this.#request !== request) return;
          this.pending = false;
          this.#failure = { error };
          this.revision++;
          this.owner!.changed();
        },
      );
      // A host callback failure belongs to the same awaited owner, not an
      // unhandled rejection detached from desktop teardown.
      void settled.catch((error) => this.owner!.retire(Promise.reject(error)));
    }
    if (this.#failure) throw this.#failure.error;
    return this.pending ? [] : this.#syntax.ranges(text, language);
  }

  literalAt(text: string, language: CodeEditorLanguage, offset: number): boolean {
    this.ranges(text, language);
    return this.pending || this.#syntax.literalAt(text, language, offset);
  }

  brackets(text: string, language: CodeEditorLanguage, offset: number) {
    this.ranges(text, language);
    return this.pending ? [] : this.#syntax.brackets(text, language, offset);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#request = null;
    this.pending = false;
    if (this.#task) this.owner!.retire(this.#task.dispose());
  }
}
