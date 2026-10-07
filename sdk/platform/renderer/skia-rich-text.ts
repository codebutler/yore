// The Skia realization of the retained `RichTextEditor`. The document, its
// selection and its history belong to the toolkit's shared rich editing owner
// (the same one the DOM renderer projects); this port lays its presented tree
// out with the native document profile, paints it, and answers the widget's
// retained commands from the owner's confirmed snapshots. A document the
// profile cannot draw is refused where the editor would be, and reported as
// the editor's error: it is never drawn without the content it cannot show.

import type { InputColor, SkiaApi, SkiaCanvas } from "./skia-api.ts";
import type { PrepareRichEditingHost, RichEditingHost } from "./rich-editing-host.ts";
import type { RichWorkerSnapshot } from "./rich-editing-contract.ts";
import type {
  RichTextAction,
  RichTextFormatCommand,
  RichTextLinkInfo,
  RichTextRange,
  RichTextResult,
  RichTextSelection,
  RichTextTreeNode,
} from "./rich-text-contract.ts";
import {
  RICH_TEXT_COLOR_INPUT_TYPE,
  richFormatInputType,
  richHistoryInputType,
} from "./rich-text-input-type.ts";
import { richRangeText, richRenderedText } from "./rich-rendered-text.ts";
import { richReplacementRanges } from "./rich-text-replacements.ts";
import { prepareSkiaRichProfile } from "./skia-rich-profile.ts";
import { SkiaRichSurface } from "./skia-rich-surface.ts";
import type { SkiaText } from "./skia-text.ts";
import { buildOffsetMap, type OffsetNode } from "../text-offsets.ts";
import type { Rect, ThemeColor, WidgetEvent, WidgetEventResponse, WidgetId } from "./types.ts";

type RichTextEvent = Extract<
  WidgetEvent,
  { type: "rich-text-input" | "rich-text-error" | "rich-text-selection" }
>;

export interface SkiaRichTextServices {
  readonly kit: SkiaApi;
  readonly text: SkiaText;
  /** Attach this projection to the widget's mounted shared owner. */
  attach(prepare: PrepareRichEditingHost): RichEditingHost;
  emit(event: RichTextEvent): WidgetEventResponse;
  /** A theme colour as it paints now. */
  color(value: ThemeColor): InputColor;
  invalidate(): void;
}

/** Commands whose DOM implementation reads a browser projection that has no
 * native equivalent yet. Each is refused by name, never answered approximately. */
const UNAVAILABLE = new Set<RichTextAction["type"]>([
  "checkpoint-nodes",
  "read-document",
  "read-nodes",
  "set-highlights",
  "reveal-highlight",
  "read-selected-embed",
  "read-embed-rect",
  "read-embed-layout",
  "read-embed-attribute",
  "replace-embed",
  "remove-embed",
  "select-embed",
  "set-embed-layout",
  "export-pdf",
]);

export class SkiaRichTextUnavailableError extends Error {
  readonly code = "ERR_SKIA_RICH_TEXT_UNAVAILABLE";
  constructor(readonly action: string) {
    super(`The Skia rich-text editor does not implement "${action}" yet`);
    this.name = "SkiaRichTextUnavailableError";
  }
}

// The profile's documents have no atomic embeds yet: the compiler refuses them.
const noEmbeds = (_node: RichTextTreeNode) => false;

function sameRect(a: Rect, b: Rect): boolean {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

function viewport(rect: Rect): Rect {
  const width = Math.max(0, rect.width),
    height = Math.max(0, rect.height);
  return {
    left: rect.left,
    top: rect.top,
    width,
    height,
    right: rect.left + width,
    bottom: rect.top + height,
  };
}

export class SkiaRichText {
  readonly #surface: SkiaRichSurface;
  readonly #owner: RichEditingHost;
  #viewport: Rect;
  #refusal: unknown = null;
  #editable = true;
  #disposed = false;
  #lastSelection: string | null = null;
  /** The theme each prepared layout's colours were resolved in, the theme of
   * the layout on screen, and the theme a pending re-layout was asked for. */
  readonly #layoutThemes = new WeakMap<object, string>();
  #presentedTheme: string | null = null;
  #requestedTheme: string | null = null;
  readonly #retired = new Error("Skia rich-text editor is retired");

  constructor(
    readonly id: WidgetId,
    private readonly services: SkiaRichTextServices,
    rect: Rect,
    html: string,
  ) {
    this.#viewport = viewport(rect);
    this.#surface = new SkiaRichSurface(
      services.kit,
      this.#viewport,
      (prepare) => services.attach(prepare),
      async (value, width, signal) => {
        // Colours resolve while the layout is prepared: remember which theme.
        const theme = this.#themeKey();
        try {
          const layout = await prepareSkiaRichProfile(
            services.text,
            value.root,
            width,
            { color: services.color, icon: () => this.#unsupportedIcon() },
            signal,
          );
          this.#layoutThemes.set(layout, theme);
          return layout;
        } catch (error) {
          // A superseded preparation is not a refusal of the document.
          if (!signal.aborted) {
            this.#refusal = error;
            services.invalidate();
          }
          throw error;
        }
      },
      () => services.invalidate(),
      (layout) => {
        this.#presentedTheme = this.#layoutThemes.get(layout) ?? null;
        queueMicrotask(() => this.#publishSelection());
      },
    );
    this.#owner = this.#surface.owner;
    this.#observe(this.#surface.open(html));
  }

  #unsupportedIcon(): never {
    throw new Error("Native rich document icons are not implemented");
  }

  /** The reason the current document cannot be drawn, or null. */
  get refusal(): unknown {
    return this.#refusal;
  }

  #check(): void {
    if (this.#disposed) throw this.#retired;
  }

  #presented(): RichWorkerSnapshot {
    this.#check();
    const snapshot = this.#owner.presented;
    if (!snapshot) throw new Error("Rich read requires a presented shared owner");
    return snapshot;
  }

  /** Report a rejected owner operation as the editor's error. */
  #observe<T>(work: Promise<T>): Promise<T> {
    work.catch((error: unknown) => {
      if (!this.#disposed) this.services.emit({ type: "rich-text-error", id: this.id, error });
    });
    return work;
  }

  #input(inputType: string, data: string | null = null): void {
    if (!this.#disposed)
      this.services.emit({
        type: "rich-text-input",
        id: this.id,
        sample: { inputType, data, composing: false },
      });
  }

  #publishSelection(): void {
    if (this.#disposed) return;
    const selection = this.#selection();
    const key = JSON.stringify(selection);
    if (key === this.#lastSelection) return;
    this.#lastSelection = key;
    this.services.emit({ type: "rich-text-selection", id: this.id, selection });
  }

  #selection(): RichTextSelection | null {
    const snapshot = this.#owner.presented;
    if (!snapshot) return null;
    const { anchor, focus } = snapshot.state.selection;
    return {
      from: Math.min(anchor, focus),
      to: Math.max(anchor, focus),
      direction: anchor === focus ? "none" : anchor < focus ? "forward" : "backward",
    };
  }

  #requireEditable(): void {
    if (!this.#editable) throw new Error("Rich editing document is read only");
  }

  /** Follow the widget's content box. A width change re-lays the document out
   * through the owner's queue; a refused document is not laid out again. */
  sync(rect: Rect): void {
    this.#check();
    const next = viewport(rect);
    if (sameRect(next, this.#viewport)) return;
    this.#viewport = next;
    if (this.#refusal) return;
    this.#observe(this.#surface.setViewport(next));
  }

  draw(canvas: SkiaCanvas, foreground: InputColor, focused: boolean): void {
    this.#check();
    // Document colours are resolved when the layout is prepared, so a layout
    // on screen from another palette or colour scheme is laid out again. A
    // change while the first layout is still being prepared is caught when
    // that layout installs: its own theme, not the time it lands, decides.
    const theme = this.#themeKey();
    if (
      this.#presentedTheme !== null &&
      this.#presentedTheme !== theme &&
      this.#requestedTheme !== theme &&
      !this.#refusal
    ) {
      this.#requestedTheme = theme;
      this.#observe(this.#owner.refreshPresentation());
    }
    const { kit } = this.services;
    const box = this.#viewport;
    const paint = new kit.Paint();
    try {
      // The word-processor recipe: the input colour, or for a read-only
      // document a faint accent wash over the window colour instead.
      paint.setColor(this.services.color({ token: this.#editable ? "input" : "window" }));
      canvas.drawRect(kit.LTRBRect(box.left, box.top, box.right, box.bottom), paint);
      if (!this.#editable) {
        paint.setColor(this.services.color({ token: "accent", opacity: 0.04 }));
        canvas.drawRect(kit.LTRBRect(box.left, box.top, box.right, box.bottom), paint);
      }
    } finally {
      paint.delete();
    }
    if (this.#refusal) {
      this.#drawRefusal(canvas);
      return;
    }
    this.#surface.draw(
      canvas,
      foreground,
      this.services.color({ token: "accent", opacity: 0.3 }),
      focused && this.#editable,
    );
  }

  #themeKey(): string {
    const tokens = ["foreground", "accent", "background", "danger"] as const;
    return tokens
      .map((token) => Array.from(this.services.color({ token, opacity: 1 })).join(","))
      .join(";");
  }

  #drawRefusal(canvas: SkiaCanvas): void {
    const { kit, text } = this.services;
    const box = this.#viewport;
    const reason =
      this.#refusal instanceof Error ? this.#refusal.message : String(this.#refusal ?? "");
    const lines = ["This document can't be drawn by the Skia renderer yet.", reason];
    const paint = new kit.Paint();
    canvas.save();
    try {
      canvas.clipRect(
        kit.LTRBRect(box.left, box.top, box.right, box.bottom),
        kit.ClipOp.Intersect,
        false,
      );
      paint.setColor(this.services.color({ token: "danger", opacity: 1 }));
      let top = box.top + 16;
      for (const line of lines)
        top += text.draw(
          canvas,
          line,
          { family: "ui", size: 14, lineHeight: 1.4 },
          box.left + 20,
          top,
          Math.max(0, box.width - 40),
          paint,
        ).height;
    } finally {
      canvas.restore();
      paint.delete();
    }
  }

  /** The editor's caret in the viewport's coordinates, or null without one. */
  caret(): Rect | null {
    if (this.#refusal || !this.#owner.presented) return null;
    return this.#surface.caret();
  }

  command(action: RichTextAction): RichTextResult | null {
    this.#check();
    if (UNAVAILABLE.has(action.type)) throw new SkiaRichTextUnavailableError(action.type);
    switch (action.type) {
      case "read-html":
        return { type: "string", value: this.#presented().current.source };
      case "checkpoint-html":
        if (action.standalone)
          return {
            type: "string-task",
            value: Promise.reject(new SkiaRichTextUnavailableError("read-standalone-html")),
          };
        return {
          type: "string-task",
          value: this.#owner.flush().then((snapshot) => {
            this.#check();
            return snapshot.current.source;
          }),
        };
      case "read-standalone-html":
      case "set-html":
      case "set-document":
      case "replace-range":
        // The DOM renderer refuses these too once the shared owner holds the
        // document (`assertBrowserOwner`): they are the retired browser path.
        throw new Error("Rich text document commands require the shared owner");
      case "load-html":
        return {
          type: "string-task",
          value: this.#owner.load(action.html).then((snapshot) => {
            this.#check();
            return snapshot.current.source;
          }),
        };
      case "receive-html": {
        const current = this.#presented();
        return {
          type: "string-task",
          value: this.#owner
            .apply({
              session: this.#owner.session,
              baseRevision: current.state.revision,
              command: { type: "receive-document", source: action.html },
            })
            .then((snapshot) => {
              this.#check();
              return snapshot.current.source;
            }),
        };
      }
      case "history-action": {
        this.#presented();
        const action_ = action.action;
        return {
          type: "string-task",
          value: this.#owner.input({ type: action_ }).then((snapshot) => {
            this.#check();
            this.#input(richHistoryInputType(action_));
            return snapshot.current.source;
          }),
        };
      }
      case "read-history":
        return { type: "history", value: this.#presented().history };
      case "read-offset-text":
        return { type: "string", value: this.#presented().state.text };
      case "read-plain-text":
        return {
          type: "string",
          value: richRenderedText(this.#presented().presentation.root, noEmbeds),
        };
      case "read-length":
        return { type: "number", value: this.#presented().state.text.length };
      case "read-selection":
        this.#presented();
        return { type: "selection", value: this.#selection() };
      case "set-selection": {
        const snapshot = this.#presented();
        this.#observe(
          this.#owner.apply({
            session: this.#owner.session,
            baseRevision: snapshot.state.revision,
            command: {
              type: "select",
              selection: { anchor: action.selection.from, focus: action.selection.to },
            },
          }),
        );
        return null;
      }
      case "read-selected-text": {
        const snapshot = this.#presented();
        return {
          type: "string",
          value: richRangeText(snapshot.presentation.root, snapshot.selection),
        };
      }
      case "format":
        this.#format(action.command, action.value);
        return null;
      case "text-color":
        this.#presented();
        this.#observe(
          this.#owner.input({ type: "text-color", color: action.color }).then(() => {
            this.#check();
            this.#input(RICH_TEXT_COLOR_INPUT_TYPE);
          }),
        );
        return null;
      case "read-format-state": {
        const value = this.#presented();
        const states: Record<string, boolean | null> = {
          ...value.fontFormat,
          ...value.scriptFormat,
          ...value.decorationFormat,
          justifyLeft: value.paragraphFormat.alignment === "left",
          justifyCenter: value.paragraphFormat.alignment === "center",
          justifyRight: value.paragraphFormat.alignment === "right",
          insertUnorderedList: value.listKind === "UL",
          insertOrderedList: value.listKind === "OL",
        };
        return {
          type: "format-state",
          value: {
            active: action.commands.filter((command) => states[command] === true),
            block: value.paragraphFormat.tag ?? "",
          },
        };
      }
      case "insert-inline":
        return {
          type: "string-task",
          value: this.#apply({
            type: "insert-inline",
            html: action.html,
            ...(action.at ? { range: action.at } : {}),
          }),
        };
      case "read-link":
        return { type: "link", value: this.#linkAt(action.at) };
      case "set-link":
        return {
          type: "string-task",
          value: this.#apply({
            type: "set-link",
            range: { ...action.range },
            href: action.href,
            ...(action.text === undefined ? {} : { text: action.text }),
          }),
        };
      case "replace-ranges": {
        const ranges = this.#ranges(action.ranges);
        return {
          type: "string-task",
          value: ranges.then((checked) =>
            this.#apply({ type: "replace-ranges", ranges: checked, text: action.text }),
          ),
        };
      }
      case "paste-text": {
        const range: RichTextRange = { ...action.range };
        return {
          type: "string-task",
          value: this.#ranges([range]).then(() =>
            action.text
              ? this.#apply({
                  type: "replace",
                  range,
                  label: "Paste",
                  content: { type: "paste-text", text: action.text },
                })
              : this.#presented().current.source,
          ),
        };
      }
      case "clear-highlights":
        // No highlight can have been set (`set-highlights` is refused), so
        // there is nothing to clear.
        return null;
      case "set-editable":
        this.#editable = action.editable;
        this.services.invalidate();
        return null;
      // The renderer answers these with its own focus and geometry.
      case "focus":
      case "read-host-rect":
        throw new Error(`Rich text "${action.type}" belongs to the renderer`);
    }
    throw new SkiaRichTextUnavailableError(action.type);
  }

  #format(command: RichTextFormatCommand, value?: string): void {
    this.#presented();
    if (command === "copy" || command === "cut")
      throw new SkiaRichTextUnavailableError(`format ${command}`);
    const work = this.#owner.format(command, value);
    this.#observe(
      work.then(() => {
        this.#check();
        this.#input(richFormatInputType(command));
      }),
    );
  }

  async #ranges(values: readonly RichTextRange[]): Promise<RichTextRange[]> {
    this.#check();
    this.#requireEditable();
    return richReplacementRanges(values, this.#presented().state.text.length);
  }

  async #apply(command: Parameters<RichEditingHost["apply"]>[0]["command"]): Promise<string> {
    this.#check();
    this.#requireEditable();
    const snapshot = this.#presented();
    const result = await this.#owner.apply({
      session: this.#owner.session,
      baseRevision: snapshot.state.revision,
      command,
    });
    this.#check();
    return result.current.source;
  }

  /** The anchor covering a flat offset, read from the presented tree. */
  #linkAt(at: number): RichTextLinkInfo | null {
    const root = this.#presented().presentation.root;
    const map = buildOffsetMap(root, { isEmbed: (node) => noEmbeds(node as RichTextTreeNode) });
    const target = map.pointAt(at, "start").node;
    const ancestors: RichTextTreeNode[] = [];
    const find = (node: RichTextTreeNode): boolean => {
      if ((node as OffsetNode) === target) return true;
      ancestors.push(node);
      for (const child of node.childNodes) if (find(child)) return true;
      ancestors.pop();
      return false;
    };
    if (!find(root)) return null;
    for (let index = ancestors.length - 1; index >= 0; index--) {
      const node = ancestors[index];
      if (node.nodeType !== 1 || node.tagName !== "A") continue;
      const span = map.spanOf(node);
      const text = (value: RichTextTreeNode): string =>
        value.nodeType === 3 ? (value.data ?? "") : value.childNodes.map(text).join("");
      return {
        from: span?.start ?? at,
        to: span?.end ?? at,
        href: node.attributes.href ?? "",
        text: text(node),
      };
    }
    return null;
  }

  dispose(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    this.#disposed = true;
    return this.#surface.dispose();
  }
}
