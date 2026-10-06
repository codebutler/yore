import { editorPrimaryModifier } from "../editor-key.ts";
import type { RichEditingHost } from "../rich-editing-host.ts";
import type { RichEditingInput } from "../rich-editing-contract.ts";

/** Browser text/IME transport. The textarea holds only the in-flight OS input,
 * never the rich document. Its worker owner supplies history and formatting. */
export class RichTextInputReceiver {
  readonly #input: HTMLTextAreaElement;
  readonly #listeners = new AbortController();
  readonly #retired = new Error("Rich text input is retired");
  #composing = false;
  #committed: string | null = null;
  #pending: Promise<void> = Promise.resolve();

  constructor(
    host: HTMLElement,
    private readonly owner: RichEditingHost,
    private readonly failure: (error: unknown) => void,
    private readonly move: (right: boolean, extend: boolean) => Promise<unknown>,
  ) {
    const input = host.ownerDocument.createElement("textarea");
    this.#input = input;
    input.setAttribute("aria-label", "Rich text input");
    input.autocomplete = "off";
    input.spellcheck = false;
    // Caret/candidate geometry belongs to the view. This receiver itself must
    // never contribute a second layout or become document content.
    Object.assign(input.style, {
      position: "absolute",
      width: "1px",
      height: "1px",
      padding: "0",
      border: "0",
      opacity: "0",
      pointerEvents: "none",
    });
    host.append(input);
    const options = { signal: this.#listeners.signal };
    const platform = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "mac" : "other";
    input.addEventListener(
      "keydown",
      (event) => {
        if (event.defaultPrevented || this.#composing || event.isComposing) return;
        if (
          (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          event.preventDefault();
          this.#observe(this.move(event.key === "ArrowRight", event.shiftKey));
          return;
        }
        if (
          editorPrimaryModifier(
            { meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey },
            platform,
          ) &&
          !event.altKey &&
          event.key.toLowerCase() === "a"
        ) {
          event.preventDefault();
          this.#observe(
            this.owner.selectFromHost(async (value) => ({
              anchor: { path: [], offset: 0 },
              focus: { path: [], offset: value.presentation.root.childNodes.length },
            })),
          );
          return;
        }
        if (input.readOnly) return;
        if (
          editorPrimaryModifier(
            { meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey },
            platform,
          ) &&
          !event.altKey &&
          event.key.toLowerCase() === "z"
        ) {
          event.preventDefault();
          this.#send({ type: event.shiftKey ? "redo" : "undo" });
        } else if (
          (event.key === "Backspace" || event.key === "Delete") &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          // An empty textarea need not emit beforeinput for deletion.
          event.preventDefault();
          this.#send({ type: "delete", direction: event.key === "Backspace" ? -1 : 1 });
        } else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          this.#send({ type: "break", kind: event.shiftKey ? "line" : "paragraph" });
        }
      },
      options,
    );
    input.addEventListener(
      "beforeinput",
      (event) => {
        if (this.#composing || event.isComposing || !event.cancelable) return;
        event.preventDefault();
        if (
          this.#committed !== null &&
          event.data === this.#committed &&
          event.inputType.startsWith("insert")
        )
          return;
        this.#accept(event);
      },
      options,
    );
    input.addEventListener(
      "input",
      (event) => {
        if (this.#composing || event.isComposing) return;
        // Uncancelable input completes in the receiver, never in the rich view.
        if (
          !(
            this.#committed !== null &&
            event.data === this.#committed &&
            event.inputType.startsWith("insert")
          )
        )
          this.#accept(event);
        input.value = "";
      },
      options,
    );
    input.addEventListener(
      "compositionstart",
      () => {
        this.#composing = true;
        this.#committed = null;
        this.#send({ type: "preedit", text: "", start: 0, length: 0 });
      },
      options,
    );
    input.addEventListener(
      "compositionupdate",
      (event) => {
        if (!this.#composing) return;
        this.#send({ type: "preedit", text: event.data, start: event.data.length, length: 0 });
      },
      options,
    );
    input.addEventListener(
      "compositionend",
      (event) => {
        if (!this.#composing) return;
        this.#composing = false;
        this.#committed = event.data;
        this.#send(
          event.data
            ? { type: "commit-composition", text: event.data }
            : { type: "cancel-composition" },
        );
        input.value = "";
        queueMicrotask(() => {
          this.#committed = null;
        });
      },
      options,
    );
    input.addEventListener(
      "blur",
      () => {
        if (!this.#composing) return;
        this.#composing = false;
        this.#send({ type: "cancel-composition" });
        input.value = "";
      },
      options,
    );
  }

  #accept(event: InputEvent): void {
    const type = event.inputType;
    if (type === "insertText" && event.data !== null)
      this.#send({ type: "insert-text", text: event.data });
    else if (type === "insertParagraph" || type === "insertLineBreak")
      this.#send({ type: "break", kind: type === "insertParagraph" ? "paragraph" : "line" });
    else if (type === "deleteContentBackward" || type === "deleteContentForward")
      this.#send({ type: "delete", direction: type === "deleteContentBackward" ? -1 : 1 });
    else if (type === "historyUndo" || type === "historyRedo")
      this.#send({ type: type === "historyUndo" ? "undo" : "redo" });
    else this.#observe(Promise.reject(new Error(`Unsupported rich text browser input: ${type}`)));
  }

  #send(command: RichEditingInput): void {
    this.#observe(this.owner.input(command));
  }

  #observe(work: Promise<unknown>): void {
    // Admission is immediate so worker ordering includes all accepted events.
    // The receipt retains failures for callers awaiting this input boundary.
    this.#pending = Promise.all([this.#pending, work]).then(() => {});
    void this.#pending.catch(() => {});
    void work.catch(this.failure);
  }

  get composing(): boolean {
    return this.#composing;
  }

  focus(): void {
    if (this.#listeners.signal.aborted) throw this.#retired;
    this.#input.focus({ preventScroll: true });
  }

  setEditable(editable: boolean): void {
    if (this.#listeners.signal.aborted) throw this.#retired;
    this.#input.readOnly = !editable;
  }

  flush(): Promise<void> {
    return this.#pending;
  }

  dispose(): void {
    this.#listeners.abort(this.#retired);
    this.#input.remove();
  }
}
