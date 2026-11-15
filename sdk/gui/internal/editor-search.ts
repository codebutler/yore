import { matchEditorSearch } from "./editor-search-matcher.ts";
import { EditorSearchTask } from "./editor-search-task.ts";
import { itemAt } from "../../std/array.ts";

/** Shared search policy. Hosts provide fields and buttons; matching and
 * replacement edits use the committed document and UTF-16 transaction offsets. */
export interface EditorSearchQuery {
  readonly text: string;
  readonly replacement: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly regexp: boolean;
}
export interface EditorSearchMatch {
  readonly from: number;
  readonly to: number;
  readonly replacement: string;
}
export interface EditorSearchState {
  readonly open: boolean;
  readonly query: EditorSearchQuery;
  readonly matches: readonly EditorSearchMatch[];
  readonly error: string | null;
  readonly pending: boolean;
}
export type EditorSearchInput =
  | { readonly action: "update"; readonly query: Partial<EditorSearchQuery> }
  | { readonly action: "next" | "previous" | "replace" | "replace-all" | "close" };

export class EditorSearch {
  readonly #task: EditorSearchTask | null;
  #revision = 0;
  #pending = false;
  #disposed = false;
  #paused = false;
  pause(): void {
    this.#paused = true;
    this.#revision++;
    this.#task?.cancel();
    this.#pending = false;
    this.#document = null;
  }
  resume(): void {
    if (!this.#paused) return;
    this.#paused = false;
    this.#document = null;
  }
  constructor(
    private readonly asyncOwner?: { changed(): void; retire(promise: Promise<void>): void },
  ) {
    this.#task = asyncOwner ? new EditorSearchTask() : null;
  }
  get revision(): number {
    return this.#revision;
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#revision++;
    if (this.#task) {
      const owner = this.asyncOwner;
      if (!owner) throw new Error("Editor search worker has no asynchronous owner");
      owner.retire(this.#task.dispose());
    }
  }
  open = false;
  #query: EditorSearchQuery = {
    text: "",
    replacement: "",
    caseSensitive: false,
    wholeWord: false,
    regexp: false,
  };
  #document: string | null = null;
  #matches: readonly EditorSearchMatch[] = [];
  #error: string | null = null;
  update(query: Partial<EditorSearchQuery>): void {
    this.resume();
    this.#revision++;
    this.#task?.cancel();
    this.#query = { ...this.#query, ...query };
    this.#document = null;
  }
  state(document: string): EditorSearchState {
    if (this.#document !== document) {
      const revision = ++this.#revision;
      this.#task?.cancel();
      this.#document = document;
      this.#matches = [];
      this.#error = null;
      this.#pending = false;
      if (this.#query.text && this.#task && !this.#paused) {
        const owner = this.asyncOwner;
        if (!owner) throw new Error("Editor search worker has no asynchronous owner");
        this.#pending = true;
        const settled = this.#task.run(document, this.#query).then(
          (result) => {
            if (this.#disposed || revision !== this.#revision) return;
            this.#matches = result.matches;
            this.#error = result.error;
            this.#pending = false;
            owner.changed();
          },
          (error: unknown) => {
            if (this.#disposed || revision !== this.#revision) return;
            this.#error = error instanceof Error ? error.message : String(error);
            this.#pending = false;
            owner.changed();
          },
        );
        void settled.catch((error: unknown) => {
          // A host callback failure retains identity through the same awaited owner.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          owner.retire(Promise.reject(error));
        });
      } else if (this.#query.text && !this.#paused) {
        try {
          this.#matches = matchEditorSearch(document, this.#query);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          this.#error = error.message;
        }
      }
    }
    return {
      open: this.open,
      query: this.#query,
      matches: this.#matches,
      error: this.#error,
      pending: this.#pending,
    };
  }
  find(
    document: string,
    selection: { anchor: number; focus: number },
    forward: boolean,
  ): EditorSearchMatch | null {
    const matches = this.state(document).matches;
    const start = Math.min(selection.anchor, selection.focus),
      end = Math.max(selection.anchor, selection.focus);
    const current = matches.findIndex((match) => match.from === start && match.to === end);
    if (current >= 0)
      return matches[(current + (forward ? 1 : matches.length - 1)) % matches.length] ?? null;
    return forward
      ? (matches.find((match) => match.from >= end) ?? itemAt(matches, 0) ?? null)
      : ([...matches].reverse().find((match) => match.to <= start) ?? matches.at(-1) ?? null);
  }
}
