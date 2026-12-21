// Retained Preview widget: the card another program draws for a letter in
// the user's mailbox (a Calendar invite with Accept and Decline, Atlas's
// directions). The toolkit cannot reach those programs, so the view comes
// from the host's `previews` service (sdk/gui/internal/host-services.ts),
// which the desktop binds to the mail service's registry of them; a host
// without one (a test run, a design preview) shows the fallback text.
//
// A Preview is given a mailbox id, never a letter's fields: the host reads
// the stored letter itself and draws a card only for one whose signed proof
// verifies, so a program cannot dress up a letter of its own making (another
// sender, an invite nobody sent) in another program's trusted card.

import { effect, untrack, type ReadSignal } from "../../../std/signal.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import type { UiHostServices } from "../host-services.ts";
import { Box } from "./box.ts";
import { Text } from "./text.ts";
import { Widget } from "./widget.ts";

const DEBUG = "yore.gui.previewDebug";

/**
 * The card the program owning a letter's kind draws for it: a Calendar
 * invite with its Accept and Decline buttons, or Atlas's directions.
 *
 * Give it `letter`, the mailbox id of a letter (`MailItem.id`). The desktop
 * reads that letter from the mailbox, checks its signature, finds the
 * program that draws its kind (loading it if it has to) and puts its card
 * here. Until then, and when the letter is not in the mailbox, is not
 * signed (a draft), fails its check, or no program draws its kind, it shows
 * its fallback text and no actions.
 *
 * @example
 * ```wren
 * import "gui/content" for Preview
 * var card = Preview.new()
 * card.letter("1234")
 * System.print(card.getLetter()) //> 1234
 * ```
 *
 * @wren-control icon=card-text size=240x120 min=40x20 event=Click
 * @wren-category Content
 */
export class Preview extends Widget {
  #letter: string | null = null;
  #fallback = "This letter can't be shown here.";
  /** Bumped by each new letter: a view that arrives late for an older one is taken down. */
  #generation = 0;
  #takeDown: (() => void) | null = null;
  /** A letter waiting for the widget to join a host. */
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
   * Shows the card for the letter with mailbox id `id` (null: nothing). The
   * same id again changes nothing.
   *
   * @wren-design label=Letter row=formula
   */
  letter(id: string | null): this {
    if (id === this.#letter) return this;
    this.#letter = id;
    untrack(() => {
      this.#show();
    });
    return this;
  }

  /** The mailbox id of the letter it shows, as last given. */
  getLetter(): string | null {
    return this.#letter;
  }

  /** `letter()` that follows a signal (the letter picked in a list). */
  bindLetter(id: ReadSignal<string | null>): this {
    return this.own(effect(() => this.letter(id.get())));
  }

  /**
   * The text shown while the card is on its way, and when there is no card
   * for the letter.
   *
   * @wren-design label=Fallback_Text
   * @wren-default "This letter can't be shown here."
   */
  fallback(text: string): this {
    this.#fallback = text;
    if (!this.#takeDown && this.#letter !== null) this.#showFallback();
    return this;
  }

  /** The text shown while there is no card. */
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
    const letter = this.#letter;
    if (letter === null) {
      this.#dropNote();
      return;
    }
    this.#showFallback();
    const services = this.hostServices;
    if (services) {
      void this.#mount(services, letter, generation);
      return;
    }
    if (this.#waiting) return;
    this.#waiting = true;
    this.whenHostServices(
      (joined) => {
        this.#waiting = false;
        const now = this.#letter;
        if (now !== null) void this.#mount(joined, now, this.#generation);
      },
      () => {
        this.#waiting = false;
        flagLog(DEBUG, "gui-preview", "no host: fallback stays", this.#letter);
      },
    );
  }

  async #mount(services: UiHostServices, letter: string, generation: number): Promise<void> {
    const host = services.previews;
    if (!host) {
      flagLog(DEBUG, "gui-preview", "host has no previews", letter);
      return;
    }
    // The view goes into a slot of its own, so a late one for an older letter
    // never touches what this widget shows now.
    const slot = new Box().flexCol().minW(0);
    let takeDown: (() => void) | null = null;
    try {
      takeDown = await host.mount(slot, letter);
    } catch (error) {
      flagLog(DEBUG, "gui-preview", "mount failed", letter, error);
      takeDown = null;
    }
    if (generation !== this.#generation || this.lifecycle === "disposed") {
      takeDown?.();
      slot.dispose();
      return;
    }
    if (!takeDown) {
      slot.dispose();
      flagLog(DEBUG, "gui-preview", "no card for the letter", letter);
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
    flagLog(DEBUG, "gui-preview", "shown", letter);
  }
}
