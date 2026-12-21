// Retained Preview widget: a view another program draws for a value of a kind
// it owns (a Calendar invite in a letter, Atlas's directions). The toolkit
// cannot reach those programs, so the view comes from the host's `previews`
// service (sdk/gui/internal/host-services.ts), which the desktop binds to the
// system's registry of them; a host without one (a test run, a design
// preview) shows the fallback text.

import type { JsonValue } from "../../../std/json-value.ts";
import { effect, untrack, type ReadSignal } from "../../../std/signal.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import type { UiHostServices } from "../host-services.ts";
import { Box } from "./box.ts";
import { Text } from "./text.ts";
import { Widget } from "./widget.ts";

/** What a Preview shows: a value, and the kind that says which program draws it. */
export interface PreviewContent {
  /** The kind of the value (a letter's `kind`: "calendar-invite"). */
  readonly kind: string;
  /** The value the owning program draws (a letter's fields). */
  readonly value: JsonValue;
}

const DEBUG = "yore.gui.previewDebug";

function sameContent(a: PreviewContent | null, b: PreviewContent | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return JSON.stringify(a.value) === JSON.stringify(b.value);
}

/**
 * A view of a value that the program owning its kind draws: a Calendar
 * invite's card in a letter, with its Accept and Decline buttons, or Atlas's
 * directions.
 *
 * Give it `preview` (a kind and a value). The desktop finds the program that
 * draws that kind, loading it if it has to, and puts its view here. Until
 * then, and when no program draws the kind, it shows its fallback text: the
 * value itself is never shown as text, since only its owner knows what is
 * safe to show of it.
 *
 * @example
 * ```wren
 * import "gui/content" for Preview
 * var card = Preview.new()
 * card.preview({"kind": "calendar-invite", "value": {"body": "{}"}})
 * System.print(card.getPreview().kind) //> calendar-invite
 * ```
 *
 * @wren-control icon=card-text size=240x120 min=40x20
 * @wren-category Content
 */
export class Preview extends Widget {
  #content: PreviewContent | null = null;
  #fallback = "This needs its app to preview. Open that app to view it.";
  /** Bumped by each new content: a view that arrives late for an older one is taken down. */
  #generation = 0;
  #takeDown: (() => void) | null = null;
  /** Content waiting for the widget to join a host. */
  #waiting = false;
  /** The fallback text while it shows (the view's slot is the view's to take down). */
  #note: Text | null = null;

  /** An empty preview. */
  constructor() {
    super("box");
    this.flexCol().minW(0).minH(0);
    this.own(() => {
      this.#generation++;
      this.#dropView();
      this.#dropNote();
    });
  }

  /**
   * Shows the view the program owning `content.kind` draws for
   * `content.value` (null: nothing). Content equal to what it shows already
   * changes nothing.
   */
  preview(content: PreviewContent | null): this {
    if (sameContent(content, this.#content)) return this;
    this.#content = content;
    untrack(() => {
      this.#show();
    });
    return this;
  }

  /** What it shows, as last given. */
  getPreview(): PreviewContent | null {
    return this.#content;
  }

  /** `preview()` that follows a signal (the letter picked in a list). */
  bindPreview(content: ReadSignal<PreviewContent | null>): this {
    return this.own(effect(() => this.preview(content.get())));
  }

  /**
   * The text shown while the view is on its way, and when no program draws
   * the kind.
   *
   * @wren-design label=Fallback_Text
   * @wren-default "This needs its app to preview. Open that app to view it."
   */
  fallback(text: string): this {
    this.#fallback = text;
    if (!this.#takeDown && this.#content) this.#showFallback();
    return this;
  }

  /** The text shown while there is no view. */
  getFallback(): string {
    return this.#fallback;
  }

  #dropView(): void {
    const takeDown = this.#takeDown;
    this.#takeDown = null;
    try {
      takeDown?.();
    } catch (error) {
      flagLog(DEBUG, "gui-preview", "take down threw", error);
    }
  }

  #dropNote(): void {
    const note = this.#note;
    this.#note = null;
    if (!note) return;
    if (note.parent === this) this.remove(note);
    note.dispose();
  }

  #showFallback(): void {
    if (this.#note) {
      this.#note.text(this.#fallback);
      return;
    }
    this.#note = new Text(this.#fallback);
    this.replaceChildren([this.#note]);
  }

  #show(): void {
    const generation = ++this.#generation;
    this.#dropView();
    const content = this.#content;
    if (!content) {
      this.#dropNote();
      return;
    }
    this.#showFallback();
    const services = this.hostServices;
    if (services) {
      void this.#mount(services, content, generation);
      return;
    }
    if (this.#waiting) return;
    this.#waiting = true;
    this.whenHostServices(
      (joined) => {
        this.#waiting = false;
        const now = this.#content;
        if (now) void this.#mount(joined, now, this.#generation);
      },
      () => {
        this.#waiting = false;
        flagLog(DEBUG, "gui-preview", "no host: fallback stays", this.#content?.kind);
      },
    );
  }

  async #mount(
    services: UiHostServices,
    content: PreviewContent,
    generation: number,
  ): Promise<void> {
    const host = services.previews;
    if (!host) {
      flagLog(DEBUG, "gui-preview", "host has no previews", content.kind);
      return;
    }
    // The view goes into a slot of its own, so a late one for older content
    // never touches what this widget shows now.
    const slot = new Box().flexCol().minW(0);
    let takeDown: (() => void) | null = null;
    try {
      takeDown = await host.mount(slot, content.kind, content.value);
    } catch (error) {
      flagLog(DEBUG, "gui-preview", "mount failed", content.kind, error);
      takeDown = null;
    }
    if (generation !== this.#generation || this.lifecycle === "disposed") {
      takeDown?.();
      slot.dispose();
      return;
    }
    if (!takeDown) {
      slot.dispose();
      flagLog(DEBUG, "gui-preview", "no program draws", content.kind);
      return;
    }
    const mounted = takeDown;
    this.#takeDown = () => {
      mounted();
      if (slot.parent === this) this.remove(slot);
      slot.dispose();
    };
    this.#dropNote();
    this.replaceChildren([slot]);
    flagLog(DEBUG, "gui-preview", "shown", content.kind);
  }
}
