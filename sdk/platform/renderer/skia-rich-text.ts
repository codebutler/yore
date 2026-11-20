import { requiredValue as checkedInvariant } from "../required-value.ts";
import { propertyAt } from "../../std/record.ts";
import { itemAt } from "../../std/array.ts";
import { promiseFrom } from "../../std/promise.ts";
import { SkiaRichParagraphCache } from "./skia-rich-paragraph.ts";
import { textMeasureTrace } from "./skia-text-measure-debug.ts";
import { skiaColor } from "./skia-values.ts";
// The Skia realization of the retained `RichTextEditor`. The document, its
// selection and its history belong to the toolkit's shared rich editing owner
// (the same one the DOM renderer projects); this port lays its presented tree
// out with the native document profile, paints it, and answers the widget's
// retained commands from the owner's confirmed snapshots. A document the
// profile cannot draw is refused where the editor would be, and reported as
// the editor's error: it is never drawn without the content it cannot show.

import { RICH_TEXT_PAGE_BLOCKS } from "./rich-text-profiles.ts";
import { isEmptyRichPage } from "./rich-page-placeholder.ts";
import {
  armsRichTextDrag,
  pastRichTextDragThreshold,
  richTextDropCommand,
  RICH_TEXT_DROP_INPUT_TYPE,
} from "./rich-text-drag.ts";
import {
  pdfFromImagePages,
  pdfPageSlices,
  pdfPrintableWidth,
  type PdfImagePage,
  type PdfPageSetup,
} from "./pdf-image-pages.ts";
import { richStandaloneHtml } from "./rich-standalone-html.ts";
import { readRichDocument } from "./rich-text-blocks-read.ts";
import type { InputColor, SkiaApi, SkiaCanvas, SkiaSvgDocument } from "./skia-api.ts";
import type { PrepareRichEditingHost, RichEditingHost } from "./rich-editing-host.ts";
import type { RichSelectionFragment, RichWorkerSnapshot } from "./rich-editing-contract.ts";
import type { EditingSessionId } from "../../gui/internal/editing-session-contract.ts";
import type {
  RichTextAction,
  RichTextEmbedInfo,
  RichTextFormatCommand,
  RichTextLinkInfo,
  RichTextProfile,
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
import type { RichTextProfileLook } from "./rich-text-profiles.ts";
import { SkiaRichSurface } from "./skia-rich-surface.ts";
import {
  awaitRichEditingGeometry as awaitEditingGeometry,
  EditingGeometryPending,
} from "./skia-editing-proxy.ts";
import type { SkiaText } from "./skia-text.ts";
import { buildOffsetMap, type OffsetNode } from "../text-offsets.ts";
import { CaretBlink } from "./caret-blink.ts";
import type { TextCaretStyle } from "./text-caret.ts";
import { isRichEmbed, richEmbedKind } from "./rich-text-embeds.ts";
import { richEmbedPlacement } from "./rich-embed-art.ts";
import { richTabTarget } from "./rich-tab-target.ts";
import { EditorClicks } from "./click-sequence.ts";
import { editorPrimaryModifier, type EditorKeyboardPlatform } from "./editor-key.ts";
import type { RichEditingInput } from "./rich-editing-contract.ts";
import { richEditorKeyCommand, richEditorNavigation } from "./rich-editor-key.ts";
import { richInputSample } from "./rich-text-input-type.ts";
import {
  richGestureSelection,
  richParagraphSelection,
  richWordSelection,
} from "./rich-text-words.ts";
import type { RichTextTreePoint, RichTextTreeSelection } from "./rich-text-contract.ts";
import { richContextMenuTarget } from "./rich-context-target.ts";
import { decodeRichTextColor, richTextColorAttribute } from "./rich-text-color-value.ts";
import {
  mapRichClipboardTree,
  prepareRichClipboardPayload,
  richClipboardShouldOffload,
} from "./rich-clipboard-payload.ts";
import { resolveRichTreePoint, richTreePath } from "./rich-text-selection.ts";
import type {
  EventModifiers,
  Rect,
  ThemeColor,
  WidgetEvent,
  WidgetEventResponse,
  WidgetId,
} from "./types.ts";

type RichTextEvent = Extract<
  WidgetEvent,
  {
    type:
      | "rich-text-input"
      | "rich-text-error"
      | "rich-text-selection"
      | "rich-text-paste"
      | "rich-text-link"
      | "rich-text-embed"
      | "rich-text-embed-geometry"
      | "rich-text-context-menu";
  }
>;

/** The most pixels a picture may decode to (50 megapixels: a large photo). */
const MAX_PICTURE_PIXELS = 50_000_000;

export interface SkiaRichTextServices {
  readonly kit: SkiaApi;
  readonly text: SkiaText;
  /** Where the viewport's coordinates start on the desktop: object boxes are
   *  reported where the editor's own box (`read-host-rect`) is. */
  origin?(): { readonly left: number; readonly top: number };
  /** The editor's page look (its profile's type and padding). */
  readonly look: RichTextProfileLook;
  readonly profile: RichTextProfile;
  /** Attach this projection to the widget's mounted shared owner. */
  attach(prepare: PrepareRichEditingHost): RichEditingHost;
  emit(event: RichTextEvent): WidgetEventResponse;
  /** A theme colour as it paints now. */
  color(value: ThemeColor): InputColor;
  /** A theme colour as it prints: ink on paper (`printPalette`). */
  printColor(value: ThemeColor): InputColor;
  invalidate(): unknown;
  /** How the host's keyboard spells shortcuts and navigation. */
  readonly keyboardPlatform?: EditorKeyboardPlatform;
  /** The host's plain-text clipboard, when it has one. */
  readonly clipboard?: {
    read(): string | null;
    write(text: string): boolean;
    /** The clipboard's HTML, when the host clipboard carries it. */
    readHtml?(): string | null;
    /** Offer plain text and HTML together, when the host clipboard can. A
     *  host whose clipboard confirms writes later (the browser's) answers
     *  with a promise; a cut deletes only once it is true. */
    writeRich?(text: string, html: string): boolean | Promise<boolean>;
    /** Reject a browser's promised write when a copy finds no selection. */
    emptyRichSelection?(): void;
  };
  /** Whether a blinking caret should hold still. */
  reducedMotion(): boolean;
  /** The bytes of a file the desktop ships (Clipart's `img/clipart/…`). */
  readAsset?(path: string, signal: AbortSignal): Promise<Uint8Array>;
}

export interface SkiaRichKey {
  readonly key: string;
  readonly modifiers: EventModifiers;
  readonly composing: boolean;
}

/** Commands whose DOM implementation reads a browser projection that has no
 * native equivalent yet. Each is refused by name, never answered approximately. */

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

type RichFindTree = {
  readonly root: RichTextTreeNode;
  readonly selections: RichTextTreeSelection[];
  readonly rects?: readonly (readonly Rect[])[];
};

export class SkiaRichText {
  caretStyle: TextCaretStyle = "block";
  readonly #preparedFind = new WeakMap<object, { find: object; tree: RichFindTree }>();
  readonly #paragraphCache = new SkiaRichParagraphCache();
  #cacheContext = "";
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
  readonly #blink: CaretBlink;
  readonly #clicks = new EditorClicks();
  #focused = false;
  /** Find's marks, in offset space; dropped once the text they were found in changes. */
  #find: {
    readonly ranges: readonly RichTextRange[];
    active: number;
    readonly text: string;
    tree?: RichFindTree;
  } | null = null;
  #composing = false;
  #pointer: {
    readonly revision: number;
    /** The presented document the gesture's points belong to. */
    readonly html: string;
    /** The selection the gesture began with: a caret, a word or a paragraph. */
    readonly origin: RichTextTreeSelection;
    selection: RichTextTreeSelection;
    /** The link a plain click began on: releasing over it opens it. */
    readonly link: { readonly href: string; readonly path: string } | null;
    /** The press count (two: a double click) and the object it began on. */
    readonly clicks: number;
    readonly object: string | null;
    /** A press on the selection (rich-text-drag.ts): where it began, and the
     *  drop point once it has moved far enough to be a drag. */
    readonly drag: {
      readonly start: { readonly x: number; readonly y: number };
      drop: RichTextTreePoint | null;
    } | null;
  } | null = null;

  constructor(
    readonly id: WidgetId,
    private readonly services: SkiaRichTextServices,
    rect: Rect,
    html: string,
  ) {
    this.#viewport = viewport(rect);
    this.#blink = new CaretBlink(() => services.invalidate());
    this.#surface = new SkiaRichSurface(
      services.kit,
      this.#viewport,
      (prepare) => services.attach(prepare),
      async (value, width, signal) => {
        // Colours resolve while the layout is prepared: remember which theme.
        const theme = this.#themeKey();
        try {
          const layout = await this.#prepareLayout(
            value.root,
            width,
            services.color.bind(services),
            signal,
          );
          try {
            const find = this.#find;
            if (
              find &&
              buildOffsetMap(value.root, {
                isEmbed: (node) => isRichEmbed(node as RichTextTreeNode),
              }).text === find.text
            ) {
              const selections = this.#treeRanges(value.root, find.ranges);
              const rects = await layout.prepareRanges(selections, signal);
              this.#preparedFind.set(layout, {
                find,
                tree: { root: value.root, selections, rects },
              });
            }
          } catch (error) {
            layout.dispose();
            throw error;
          }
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
        const prepared = this.#preparedFind.get(layout);
        if (prepared && prepared.find === this.#find) this.#find.tree = prepared.tree;
        queueMicrotask(() => {
          this.#publishSelection();
          this.#publishObjectGeometry();
        });
      },
    );
    this.#owner = this.#surface.owner;
    void this.#observe(this.#surface.open(html));
  }

  // ── embedded objects ────────────────────────────────────────────────────
  // As in the browser's projection, an object's id lives as long as the
  // document it was read from: an edit mints new ids and drops the object
  // selection; a selection-only presentation (a click) keeps both.
  #objectIds: {
    readonly html: string;
    readonly byPath: Map<string, string>;
    readonly byId: Map<string, readonly number[]>;
  } | null = null;
  #objectSeq = 0;
  #selectedObject: string | null = null;
  #lastGeometry: string | null = null;
  // Commands that replace an object and select its successor (layout,
  // replace) hold geometry reports until they settle, so the edit's own
  // presentation does not report the selection gone in between.
  #objectCommands = 0;

  #objectTable() {
    const html = this.#presented().presentation.html;
    if (this.#objectIds?.html !== html) {
      this.#objectIds = { html, byPath: new Map(), byId: new Map() };
      this.#selectedObject = null;
    }
    return this.#objectIds;
  }

  #objectId(path: readonly number[]): string {
    const table = this.#objectTable();
    const key = path.join("/");
    let id = table.byPath.get(key);
    if (!id) {
      id = `e${String(++this.#objectSeq)}`;
      table.byPath.set(key, id);
      table.byId.set(id, path);
    }
    return id;
  }

  #objectNode(
    id: string,
  ): { readonly node: RichTextTreeNode; readonly path: readonly number[] } | null {
    const path = this.#objectTable().byId.get(id);
    if (!path) return null;
    let node: RichTextTreeNode | undefined = this.#presented().presentation.root;
    for (const index of path) node = node ? itemAt(node.childNodes, index) : undefined;
    return node && isRichEmbed(node) ? { node, path } : null;
  }

  #objectInfo(id: string): RichTextEmbedInfo | null {
    const found = this.#objectNode(id);
    if (!found) return null;
    const key = found.path.join("/");
    const box = this.#surface.objectBoxes()?.boxes.find(({ path }) => path.join("/") === key);
    if (!box) return null;
    const root = this.#presented().presentation.root;
    const origin = this.services.origin?.() ?? { left: 0, top: 0 };
    const rect = box.rect;
    return {
      id,
      kind: richEmbedKind(found.node),
      from: this.#offsetOf(root, { path: found.path, offset: 0 }) ?? 0,
      rect: {
        ...rect,
        left: rect.left + origin.left,
        right: rect.right + origin.left,
        top: rect.top + origin.top,
        bottom: rect.bottom + origin.top,
      },
    };
  }

  /** The object whose art is under a viewport position, or null. */
  #objectAt(x: number, y: number): RichTextEmbedInfo | null {
    const objects = this.#surface.objectBoxes();
    if (!objects || objects.revision !== this.#owner.presented?.state.revision) return null;
    const box = objects.boxes.find(
      ({ rect }) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom,
    );
    return box ? this.#objectInfo(this.#objectId(box.path)) : null;
  }

  /** Report the selected object's box whenever it changes (a scroll, a
   * re-layout) and null once there is none. */
  #publishObjectGeometry(): void {
    if (this.#disposed || !this.#owner.presented || this.#objectCommands) return;
    this.#objectTable();
    const info = this.#selectedObject ? this.#objectInfo(this.#selectedObject) : null;
    if (!info) this.#selectedObject = null;
    const geometry = info ? { id: info.id, rect: info.rect } : null;
    const key = JSON.stringify(geometry);
    if (key === this.#lastGeometry) return;
    this.#lastGeometry = key;
    this.services.emit({ type: "rich-text-embed-geometry", id: this.id, geometry });
    this.services.invalidate();
  }

  /** The selected object's outline: a 2px dashed accent ring 2px outside its
   * art, as the word processor's `.selected` rule draws it (Chromium dashes a
   * 2px outline 4 on, 2 off). */
  #drawObjectOutline(canvas: SkiaCanvas): void {
    if (!this.#owner.presented) return;
    const info = this.#selectedObject ? this.#objectInfo(this.#selectedObject) : null;
    if (!info) return;
    const { kit } = this.services;
    const paint = new kit.Paint();
    const dash = kit.PathEffect.MakeDash([4, 2]);
    try {
      const ring = RICH_TEXT_PAGE_BLOCKS.selectedObject;
      // The stroke is centred on the ring's line: half its width out from
      // the outline's offset, and the corners rounded around that offset.
      const out = ring.offset + ring.width / 2;
      const radius = ring.radius + ring.offset;
      paint.setStyle(kit.PaintStyle.Stroke);
      paint.setStrokeWidth(ring.width);
      paint.setAntiAlias(true);
      paint.setPathEffect(dash);
      paint.setColor(this.services.color(ring.color));
      // The info is in desktop coordinates; this canvas draws the viewport's.
      const origin = this.services.origin?.() ?? { left: 0, top: 0 };
      const left = info.rect.left - origin.left,
        top = info.rect.top - origin.top;
      canvas.drawRRect(
        kit.RRectXY(
          kit.LTRBRect(
            left - out,
            top - out,
            left + info.rect.width + out,
            top + info.rect.height + out,
          ),
          radius,
          radius,
        ),
        paint,
      );
    } finally {
      paint.delete();
      dash.delete();
    }
  }

  /** Embedded art's SVG documents, parsed once per source and kept until the
   * editor goes: a layout on screen draws them, so none is freed under it. */
  readonly #arts = new Map<string, SkiaSvgDocument>();
  readonly #pictures = new Map<string, SkiaSvgDocument>();

  #art(source: string): SkiaSvgDocument {
    let document = this.#arts.get(source);
    if (!document) {
      document = this.services.text.makeSvg(new TextEncoder().encode(source));
      this.#arts.set(source, document);
    }
    return document;
  }

  /** A picture's image, decoded once per source and drawn into its box. */
  #picture(bytes: Uint8Array): SkiaSvgDocument {
    const key = `${String(bytes.length)}:${bytes.subarray(0, 64).join(",")}:${bytes.subarray(-64).join(",")}`;
    let document = this.#pictures.get(key);
    if (!document) {
      const { kit } = this.services;
      const image = kit.MakeImageFromEncoded(bytes);
      if (!image) throw new Error("Native picture could not be decoded");
      // A document's bytes are not trusted: a small file can claim a huge
      // image. The header gives its size before any pixels are decoded.
      if (image.width() * image.height() > MAX_PICTURE_PIXELS) {
        image.delete();
        throw new Error("Native picture is too large to draw");
      }
      document = {
        width: image.width(),
        height: image.height(),
        render: (canvas, x, y, width, height) => {
          canvas.drawImageRectOptions(
            image,
            kit.XYWHRect(0, 0, image.width(), image.height()),
            kit.XYWHRect(x, y, width, height),
            kit.FilterMode.Linear,
            kit.MipmapMode.None,
          );
        },
        delete: () => {
          image.delete();
        },
      };
      this.#pictures.set(key, document);
    }
    return document;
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

  /** What a screen reader is told: the offset text (blocks on their own
   *  lines), the selection in it, and whether it is being composed or is
   *  read only. Null before the first presentation. */
  accessibility(): {
    readonly session: EditingSessionId;
    readonly revision: number;
    readonly text: string;
    readonly anchor: number;
    readonly focus: number;
    readonly composing: boolean;
    readonly readOnly: boolean;
  } | null {
    if (this.#disposed) return null;
    const snapshot = this.#owner.presented;
    if (!snapshot) return null;
    return {
      session: this.#owner.session,
      revision: snapshot.state.revision,
      text: snapshot.state.text,
      anchor: snapshot.state.selection.anchor,
      focus: snapshot.state.selection.focus,
      composing: this.composing,
      readOnly: !this.#editable,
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
    // A resize may scroll (the caret is kept in view) without a new
    // presentation: the selected object's geometry follows.
    void this.#observe(
      this.#surface.setViewport(next).then(() => {
        if (!this.#disposed) this.#publishObjectGeometry();
      }),
    );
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
      void this.#observe(this.#owner.refreshPresentation());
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
        paint.setColor(this.services.color(RICH_TEXT_PAGE_BLOCKS.readOnlyWash));
        canvas.drawRect(kit.LTRBRect(box.left, box.top, box.right, box.bottom), paint);
      }
    } finally {
      paint.delete();
    }
    if (this.#refusal) {
      this.#drawRefusal(canvas);
      return;
    }
    if (!this.#owner.presented) {
      const paint = new kit.Paint();
      try {
        paint.setColor(foreground);
        this.services.text.draw(
          canvas,
          "Preparing document…",
          { family: "ui", size: 14 },
          box.left + 12,
          box.top + 12,
          Math.max(0, box.width - 24),
          paint,
        );
      } finally {
        paint.delete();
      }
      return;
    }
    this.#surface.caretStyle = this.caretStyle;
    this.#surface.draw(
      canvas,
      foreground,
      this.services.color({ token: "accent", opacity: 0.3 }),
      focused && this.#editable && this.#blink.visible,
      this.#highlightRects(),
      this.services.profile === "word-processor" &&
        this.#hasPresentation() &&
        isEmptyRichPage(this.#owner.presented.presentation.root)
        ? (surface, x, y) => {
            const hint = RICH_TEXT_PAGE_BLOCKS.placeholder;
            const { look, text } = this.services;
            const paint = new kit.Paint();
            try {
              paint.setColor(this.services.color(hint.color));
              text.draw(
                surface,
                hint.text,
                { family: "serif", size: look.size, lineHeight: look.lineHeight },
                x + look.padding.left,
                y + look.padding.top,
                Math.max(0, box.width - look.padding.left - look.padding.right),
                paint,
              );
            } finally {
              paint.delete();
            }
          }
        : undefined,
      this.services.color({ token: this.#editable ? "input" : "window" }),
    );
    canvas.save();
    try {
      canvas.clipRect(
        kit.LTRBRect(box.left, box.top, box.right, box.bottom),
        kit.ClipOp.Intersect,
        false,
      );
      this.#drawObjectOutline(canvas);
    } finally {
      canvas.restore();
    }
  }

  #themeKey(): string {
    const tokens = ["foreground", "accent", "background", "danger"] as const;
    return tokens
      .map((token) => Array.from(this.services.color({ token, opacity: 1 })).join(","))
      .join(";");
  }

  /** Find's marks as the word processor paints them: accent at 0.25, the
   * current one at 0.5. */
  // Host callbacks can change the owner while a draw is being prepared.
  #hasPresentation(): boolean {
    return this.#owner.presented !== null;
  }

  #highlightRects(): {
    readonly rect: Rect;
    readonly color: InputColor;
    readonly text?: InputColor;
  }[] {
    const find = this.#find;
    const snapshot = this.#owner.presented;
    if (!find || !snapshot) return [];
    if (snapshot.state.text !== find.text) {
      this.#find = null;
      return [];
    }
    // Mapped once per presentation, not per frame.
    if (find.tree?.root !== snapshot.presentation.root) {
      const root = snapshot.presentation.root;
      const tree: RichFindTree = {
        root,
        selections: this.#treeRanges(root, find.ranges),
        rects: [],
      };
      find.tree = tree;
      // Initial Find has no revision to prefetch at install. Fill its retained
      // answers asynchronously instead of querying every match on every paint.
      setTimeout(() => {
        if (this.#disposed || this.#find !== find || find.tree !== tree) return;
        void this.#surface
          .prepareRanges(tree.selections)
          .then((rects) => {
            if (this.#disposed || this.#find !== find || find.tree !== tree) return;
            find.tree = { ...tree, rects };
            this.services.invalidate();
          })
          .catch((error: unknown) => {
            textMeasureTrace("rich-highlight-unavailable", { error: String(error) });
          });
      }, 0);
    }
    const marks: { rect: Rect; color: InputColor; text?: InputColor }[] = [];
    // The current match also repaints its text in the foreground, as the
    // word processor's active highlight does, so a match coloured near the
    // accent stays readable.
    const foreground = this.services.color({ token: "foreground", opacity: 1 });
    const activeColor = this.services.color(RICH_TEXT_PAGE_BLOCKS.findActive);
    const matchColor = this.services.color(RICH_TEXT_PAGE_BLOCKS.findMatch);
    const tree = find.tree;
    tree.selections.forEach((selection, index) => {
      const active = index === find.active;
      const color = active ? activeColor : matchColor;
      const rects = tree.rects;
      for (const rect of rects
        ? (rects[index] ?? [])
        : this.#surface.paintGeometry(() => this.#surface.rangeRects(selection), []))
        marks.push(active ? { rect, color, text: foreground } : { rect, color });
    });
    return marks;
  }

  #drawRefusal(canvas: SkiaCanvas): void {
    const { kit, text } = this.services;
    const box = this.#viewport;
    const refusal: unknown = this.#refusal;
    // Preserve the diagnostic spelling of arbitrary rejected values, including custom toString.
    // eslint-disable-next-line typescript/no-base-to-string
    const reason = refusal instanceof Error ? refusal.message : String(refusal ?? "");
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

  // ── input ──────────────────────────────────────────────────────────────

  get composing(): boolean {
    return this.#composing;
  }

  /** Keyboard focus moved onto or off the editor. Losing it ends any
   * composition, as the browser's input element does. */
  focus(focused: boolean): void {
    this.#check();
    this.#focused = focused;
    if (!focused) {
      this.#clicks.reset();
      this.cancelComposition();
    }
    this.#syncBlink();
    this.services.invalidate();
  }

  #syncBlink(): void {
    this.#blink.enable(this.#focused && !this.#composing && !this.services.reducedMotion());
    this.#blink.reset();
  }

  /** Discard provisional text while retaining keyboard focus. */
  cancelComposition(): void {
    this.#check();
    if (!this.#composing) return;
    this.#composing = false;
    this.#send({ type: "cancel-composition" });
    this.#syncBlink();
    this.services.invalidate();
  }

  /** Text and composition from the host's text-input service. An input method
   * ends a composition with its final text, which commits it. */
  textInput(
    input:
      | { readonly type: "text"; readonly text: string }
      | {
          readonly type: "preedit";
          readonly text: string;
          readonly start: number;
          readonly length: number;
        },
  ): void {
    this.#check();
    if (!this.#editable) return;
    if (input.type === "text") {
      if (this.#composing) {
        this.#composing = false;
        this.#send({ type: "commit-composition", text: input.text });
      } else if (input.text) this.#send({ type: "insert-text", text: input.text });
    } else {
      if (!this.#composing && !input.text) return;
      this.#composing = true;
      this.#send({
        type: "preedit",
        text: input.text,
        start: input.start,
        length: input.length,
      });
    }
    this.#syncBlink();
  }

  /** A key the widget's own handlers left alone. Returns whether it was an
   * editing key here: navigation, select all, deletion, line breaks, undo
   * and redo, and the clipboard. A read-only document only navigates, selects
   * and copies; its editing keys are not handled, never failed. */
  key({ key, modifiers, composing }: SkiaRichKey): boolean {
    this.#check();
    // Escape ends a text drag where it began; its release then does nothing.
    if (key === "Escape" && this.#pointer?.drag?.drop) {
      this.#pointer = null;
      this.#surface.setDropPoint(0, null);
      return true;
    }
    if (composing || this.#composing || !this.#owner.presented) return false;
    const platform = this.services.keyboardPlatform ?? "other";
    const navigation = richEditorNavigation(key, modifiers, platform);
    if (navigation) {
      void this.#observe(this.#navigate(navigation));
      this.#blink.reset();
      return true;
    }
    if (editorPrimaryModifier(modifiers, platform) && !modifiers.alt) {
      const lower = key.toLowerCase();
      if (lower === "c" || lower === "x") return this.#copy(lower === "x");
      if (lower === "v") return this.#paste(modifiers.shift);
    }
    const command = richEditorKeyCommand(key, modifiers, platform);
    if (!command) return false;
    if (command.type === "select-all") {
      void this.#observe(
        this.#owner.selectFromHost((value) =>
          promiseFrom(() => ({
            anchor: { path: [], offset: 0 },
            focus: { path: [], offset: value.presentation.root.childNodes.length },
          })),
        ),
      );
      return true;
    }
    if (!this.#editable) return false;
    this.#send(command);
    return true;
  }

  #navigate(navigation: NonNullable<ReturnType<typeof richEditorNavigation>>): Promise<unknown> {
    const { direction, extend } = navigation;
    // Left and Right stay physical: the layout resolves them with the
    // paragraph's direction. Up, Down, Home and End are already logical.
    const logical = direction === "left" || direction === "backward" ? -1 : 1;
    const physical = direction === "left" || direction === "right" ? direction : null;
    switch (navigation.granularity) {
      case "line":
        return this.#surface.moveVertical(logical, extend);
      case "character":
      case "word":
        if (!physical) throw new Error("Rich character and word moves are Left or Right");
        return this.#surface.moveHorizontal(physical, navigation.granularity, extend);
      case "lineboundary":
        return physical
          ? this.#surface.moveLineEdge(physical, extend)
          : this.#surface.moveBoundary("line", logical, extend);
      case "paragraphboundary":
        return this.#surface.moveBoundary("paragraph", logical, extend);
      case "documentboundary":
        return this.#surface.moveBoundary("document", logical, extend);
    }
  }

  /** Copy (or cut) the selection: its rendered text, and, where the host
   * clipboard takes HTML, the selection's markup with theme colours written as
   * the colours they paint now (the browser's copy does the same). */
  #copy(cut: boolean): boolean {
    const clipboard = this.services.clipboard;
    if (!clipboard) throw new Error("Rich clipboard requires a host clipboard service");
    if (cut && !this.#editable) return false;
    // With nothing selected the browser's copy leaves the clipboard alone (its
    // deferred write is rejected), and so does this one. The key is still the
    // editor's, so it does nothing else either.
    const write = async (fragment: RichSelectionFragment, signal: AbortSignal) => {
      if (!fragment.offsetText) {
        clipboard.emptyRichSelection?.();
        return;
      }
      if (!clipboard.writeRich) {
        const text = richClipboardShouldOffload(fragment.offsetText.length)
          ? (await prepareRichClipboardPayload(fragment.root, "text", signal)).text
          : richRenderedText(fragment.root, isRichEmbed);
        if (!clipboard.write(text))
          throw new Error("The host clipboard refused the copied content");
        return;
      }
      const source = await mapRichClipboardTree(
        fragment.root,
        (node) => {
          const value = propertyAt(node.attributes, richTextColorAttribute);
          if (value === undefined) return node.attributes;
          const [r, g, b, a] = skiaColor(this.services.color(decodeRichTextColor(value)));
          const color = `rgba(${String(Math.round(r * 255))}, ${String(Math.round(g * 255))}, ${String(Math.round(b * 255))}, ${String(a)})`;
          const { [richTextColorAttribute]: _resolved, ...attributes } = node.attributes;
          const style = (propertyAt(attributes, "style") ?? "")
            .replace(/(^|;)\s*color\s*:[^;]*/giu, "$1")
            .trim();
          return {
            ...attributes,
            style: `${style}${style && !style.endsWith(";") ? ";" : ""}color: ${color}`,
          };
        },
        signal,
      );
      const { text, html: htmlPayload } = richClipboardShouldOffload(fragment.offsetText.length)
        ? await prepareRichClipboardPayload(source, "skia", signal)
        : await (async () => {
            const { admitRichHtmlTree } = await import("./rich-text-html.ts");
            const { wordProcessorPolicy } = await import("./rich-text-policy.ts");
            return {
              text: richRenderedText(fragment.root, isRichEmbed),
              html: admitRichHtmlTree(
                source,
                wordProcessorPolicy(() => true),
              ).html,
            };
          })();
      const html = typeof htmlPayload === "string" ? htmlPayload : await htmlPayload.text();
      const written = await clipboard.writeRich(text, html);
      if (!written) throw new Error("The host clipboard refused the copied content");
    };
    void this.#observe(
      (cut ? this.#owner.cutInput(write) : this.#owner.copyInput(write)).then(() => {
        if (cut) this.#input("deleteByCut");
      }),
    );
    return true;
  }

  /** Paste the host clipboard, asking the application first as the browser's
   * paste event does (it may cancel or replace the content). HTML is pasted
   * as HTML (sanitized by the owner's policy) unless Shift is held. */
  #paste(shift: boolean): boolean {
    const clipboard = this.services.clipboard;
    if (!clipboard) throw new Error("Rich clipboard requires a host clipboard service");
    if (!this.#editable) return false;
    const text = clipboard.read() ?? "";
    const html = clipboard.readHtml?.() ?? "";
    if (!text && !html) return true;
    const response = this.services.emit({
      type: "rich-text-paste",
      id: this.id,
      sample: { text, html, shift },
    });
    const verdict = response.type === "rich-text-paste" ? response.verdict : "default";
    if (verdict === "cancel") return true;
    this.#send({
      type: "paste",
      content:
        typeof verdict === "object"
          ? "insertHtml" in verdict
            ? { type: "html", html: verdict.insertHtml }
            : { type: "paste-text", text: verdict.insertText }
          : html && !shift
            ? { type: "html", html }
            : { type: "paste-text", text },
    });
    return true;
  }

  /** A secondary press: the caret moves to the pressed place unless it was
   * inside the selection, then the application is asked for its menu. Returns
   * whether the application showed one. */
  contextMenu(
    x: number | null,
    y: number | null,
    clientX: number,
    clientY: number,
    modifiers: EventModifiers,
  ): boolean {
    try {
      return this.#contextMenu(x, y, clientX, clientY, modifiers);
    } catch (error) {
      if (!(error instanceof EditingGeometryPending)) throw error;
      this.#geometryInput(() => {
        this.#contextMenu(x, y, clientX, clientY, modifiers);
      });
      return true;
    }
  }

  #contextMenu(
    x: number | null,
    y: number | null,
    clientX: number,
    clientY: number,
    modifiers: EventModifiers,
  ): boolean {
    this.#check();
    const snapshot = this.#owner.presented;
    if (!snapshot || this.#refusal) return false;
    let selection = this.#selection();
    let moved = false;
    // A keyboard-invoked menu acts on the selection where it is.
    const hit = x === null || y === null ? null : this.#surface.hitAt(x, y);
    if (hit && hit.revision === snapshot.state.revision) {
      const place = richContextMenuTarget(
        selection,
        this.#offsetOf(snapshot.presentation.root, hit.point),
      );
      if (place.move) {
        this.command({ type: "set-selection", selection: place.move });
        selection = place.selection;
        moved = true;
      }
    }
    const caret = selection ? Math.min(selection.from, selection.to) : null;
    const response = this.services.emit({
      type: "rich-text-context-menu",
      id: this.id,
      sample: {
        clientX,
        clientY,
        modifiers,
        selection,
        selectedText: moved ? "" : richRangeText(snapshot.presentation.root, snapshot.selection),
        link: caret === null ? null : this.#linkAt(caret),
        embed: x === null || y === null ? null : this.#objectAt(x, y),
        editable: this.#editable,
      },
    });
    return response.type !== "ignored";
  }

  /** A tree point's offset in the editing offset space. */
  #offsetOf(root: RichTextTreeNode, point: RichTextTreePoint): number | null {
    const map = buildOffsetMap(root, { isEmbed: (node) => isRichEmbed(node as RichTextTreeNode) });
    return map.offsetOf(resolveRichTreePoint(root, point), point.offset);
  }

  /** Offset ranges as tree selections, in the presented document. */
  #treeRanges(root: RichTextTreeNode, ranges: readonly RichTextRange[]): RichTextTreeSelection[] {
    const map = buildOffsetMap(root, { isEmbed: (node) => isRichEmbed(node as RichTextTreeNode) });
    const point = (offset: number, bias: "start" | "end"): RichTextTreePoint => {
      const at = map.pointAt(offset, bias);
      const path = richTreePath(root, at.node as RichTextTreeNode);
      if (!path) throw new Error("Rich offset is outside the presented document");
      return { path, offset: at.offset };
    };
    return ranges.map((range) => ({
      anchor: point(range.from, "start"),
      focus: point(range.to, "end"),
    }));
  }

  #send(command: RichEditingInput): void {
    const sample = richInputSample(command);
    this.#blink.reset();
    void this.#observe(
      this.#owner.input(command).then(() => {
        // Only accepted, presented input reaches the application's dirty and
        // save hooks; a provisional composition is not a persistence event.
        if (sample && !this.#disposed)
          this.services.emit({ type: "rich-text-input", id: this.id, sample });
      }),
    );
  }

  /** A primary-button gesture in the viewport's coordinates. Two presses
   * select a word and three a paragraph; Shift extends the selection. The
   * selection is painted while the gesture runs and sent once, when it ends.
   * A press on the selection that moves drags it (`copy`: Option or Ctrl,
   * read when it drops). */
  pointer(
    phase: "down" | "move" | "up" | "cancel",
    x: number,
    y: number,
    shift: boolean,
    time: number,
    copy = false,
  ): void {
    if (phase === "move") this.#surface.scrollTowards(x, y);
    this.#geometryInput(() => {
      this.#pointerInput(phase, x, y, shift, time, copy);
    });
  }

  #geometryDepth = 0;
  #geometryQueue: Promise<void> | null = null;
  readonly #geometryLifetime = new AbortController();
  #geometryInput(read: () => void): void {
    if (!this.#geometryQueue) {
      try {
        read();
        return;
      } catch (error) {
        if (!(error instanceof EditingGeometryPending)) throw error;
      }
    }
    const started = performance.now();
    textMeasureTrace("rich-replay-queued", { depth: ++this.#geometryDepth });
    const run = (this.#geometryQueue ?? Promise.resolve()).then(() =>
      awaitEditingGeometry(read, this.#geometryLifetime.signal),
    );
    const settled = run
      .catch((error: unknown) => {
        if (!this.#disposed) this.services.emit({ type: "rich-text-error", id: this.id, error });
      })
      .finally(() => {
        textMeasureTrace("rich-replay", {
          depth: --this.#geometryDepth,
          ms: performance.now() - started,
        });
        if (this.#geometryQueue === settled) this.#geometryQueue = null;
      });
    this.#geometryQueue = settled;
  }

  #pointerInput(
    phase: "down" | "move" | "up" | "cancel",
    x: number,
    y: number,
    shift: boolean,
    time: number,
    copy: boolean,
  ): void {
    this.#check();
    if (this.#refusal) return;
    if (phase === "cancel") {
      this.#pointer = null;
      this.#surface.setProvisional(0, null);
      this.#surface.setDropPoint(0, null);
      return;
    }
    if (phase === "down") {
      const snapshot = this.#owner.presented;
      if (!snapshot) return;
      const hit = this.#surface.hitAt(x, y);
      const overSelection = this.#surface.overSelection(x, y);
      const link = this.#linkUnder(x, y);
      const clicks = this.#clicks.press(x, y, time);
      if (hit.revision !== snapshot.state.revision) return;
      const root = snapshot.presentation.root;
      const caret = shift ? snapshot.selection.anchor : hit.point;
      const origin =
        clicks === 2
          ? richWordSelection(root, hit.point, isRichEmbed)
          : clicks === 3
            ? richParagraphSelection(root, hit.point, isRichEmbed)
            : { anchor: caret, focus: caret };
      const selection = richGestureSelection(origin, hit.point);
      const drag = armsRichTextDrag({
        clicks,
        shift,
        overSelection,
        editable: this.#editable,
      })
        ? { start: { x, y }, drop: null }
        : null;
      this.#pointer = {
        revision: hit.revision,
        html: snapshot.presentation.html,
        origin,
        selection,
        link: clicks === 1 && !shift ? link : null,
        clicks,
        object: this.#objectAt(x, y)?.id ?? null,
        drag,
      };
      // A press on the selection keeps it painted: it may be a drag.
      if (!drag) this.#surface.setProvisional(hit.revision, selection);
      this.#blink.reset();
      return;
    }
    const gesture = this.#pointer;
    if (!gesture) return;
    if (phase === "move") {
      const hit = this.#surface.hitAt(x, y);
      if (this.#owner.presented?.presentation.html !== gesture.html) {
        this.#pointer = null;
        this.#surface.setProvisional(0, null);
        this.#surface.setDropPoint(0, null);
        return;
      }
      if (gesture.drag) {
        if (gesture.drag.drop || pastRichTextDragThreshold(gesture.drag.start, { x, y })) {
          gesture.drag.drop = hit.point;
          this.#surface.setDropPoint(hit.revision, hit.point);
        }
        return;
      }
      gesture.selection = richGestureSelection(gesture.origin, hit.point);
      this.#surface.setProvisional(hit.revision, gesture.selection);
      return;
    }
    const link = gesture.link && this.#linkUnder(x, y);
    this.#pointer = null;
    if (gesture.drag?.drop) {
      this.#surface.setDropPoint(0, null);
      this.#drop(gesture.revision, gesture.drag.drop, copy);
      return;
    }
    // A click (press and release over the same link) is the link's, as the
    // browser's click event is: the application may open it. The caret moves
    // there either way.
    if (link && link.path === gesture.link.path)
      this.services.emit({ type: "rich-text-link", id: this.id, href: link.href });
    // Every click reports the object it was on, or null (the browser's click
    // event on an embed or beside one); a second press on one is its double
    // click.
    const object = this.#objectAt(x, y);
    const clicked = object && object.id === gesture.object ? object : null;
    this.services.emit({
      type: "rich-text-embed",
      id: this.id,
      embed: clicked ? { ...clicked, double: false } : null,
    });
    if (clicked && gesture.clicks === 2)
      this.services.emit({
        type: "rich-text-embed",
        id: this.id,
        embed: { ...clicked, double: true },
      });
    void this.#observe(
      this.#owner
        // Commit after the input queued before it. A selection-only change in
        // between (the first press of a double click) leaves the tree the
        // gesture measured; any edit makes its points stale.
        .selectFromHost((value) => {
          return promiseFrom(() => {
            if (value.presentation.html !== gesture.html)
              throw new Error("Rich pointer selection outlived its document");
            return gesture.selection;
          });
        })
        .finally(() => {
          if (!this.#disposed) this.#surface.setProvisional(0, null);
        }),
    );
  }

  /** Drops the selection at `point` (a text drag's release), one step. */
  #drop(revision: number, point: RichTextTreePoint, copy: boolean): void {
    const snapshot = this.#owner.presented;
    if (!snapshot || snapshot.state.revision !== revision) return;
    const target = this.#offsetOf(snapshot.presentation.root, point);
    if (target === null) return;
    const command = richTextDropCommand(snapshot.state.selection, target, copy);
    if (!command) return;
    this.#blink.reset();
    void this.#observe(
      this.#owner
        .apply({ session: this.#owner.session, baseRevision: revision, command })
        .then(() => {
          if (!this.#disposed)
            this.services.emit({
              type: "rich-text-input",
              id: this.id,
              sample: { inputType: RICH_TEXT_DROP_INPUT_TYPE, data: null, composing: false },
            });
        }),
    );
  }

  /** Whether a viewport position is over a link's text. */
  overLink(x: number, y: number): boolean {
    if (this.#disposed || this.#refusal) return false;
    return this.#surface.paintGeometry(() => this.#linkUnder(x, y) !== null, false);
  }

  /** The link (`<a href>`) drawn under a viewport position, or null: the
   * position must be over the link's own text, not merely nearest to it. */
  #linkUnder(x: number, y: number): { readonly href: string; readonly path: string } | null {
    const snapshot = this.#owner.presented;
    if (!snapshot || this.#surface.resizePending) return null;
    const { point } = this.#surface.hitAt(x, y);
    let node = snapshot.presentation.root;
    let found: { node: RichTextTreeNode; path: readonly number[] } | null = null;
    for (let depth = 0; depth < point.path.length; depth++) {
      const childIndex = point.path[depth];
      if (childIndex === undefined) return null;
      const child = node.childNodes[childIndex];
      if (!child) return null;
      node = child;
      if (
        node.nodeType === 1 &&
        node.tagName === "A" &&
        propertyAt(node.attributes, "href") !== undefined
      )
        found = { node, path: point.path.slice(0, depth + 1) };
    }
    if (!found) return null;
    const at = this.#surface.documentPoint(x, y);
    const rects = this.#surface.rangeRects({
      anchor: { path: found.path, offset: 0 },
      focus: { path: found.path, offset: found.node.childNodes.length },
    });
    const inside = rects.some(
      (rect) => at.x >= rect.left && at.x < rect.right && at.y >= rect.top && at.y < rect.bottom,
    );
    return inside
      ? {
          href: checkedInvariant(found.node.attributes.href, "required found.node.attributes.href"),
          path: found.path.join("/"),
        }
      : null;
  }

  scroll(dx: number, dy: number): void {
    this.#check();
    this.#surface.scrollBy(dx, dy);
    this.#publishObjectGeometry();
  }

  /** The editor's caret in the viewport's coordinates, or null without one. */
  caret(): Rect | null {
    // A resize's layout is still being made: no caret until it lands.
    if (this.#refusal || !this.#owner.presented || this.#surface.resizePending) return null;
    return this.#surface.paintGeometry(() => this.#surface.caret(), null);
  }

  command(action: RichTextAction): RichTextResult | null {
    this.#check();
    switch (action.type) {
      case "read-html":
        return { type: "string", value: this.#presented().current.source };
      case "checkpoint-document":
        return {
          type: "document-snapshot-task",
          value: this.#owner.flush().then((snapshot) => {
            this.#check();
            return { html: snapshot.current.source, tree: snapshot.current.root };
          }),
        };
      case "checkpoint-tree":
        return {
          type: "tree-task",
          value: this.#owner.flush().then((snapshot) => {
            this.#check();
            return snapshot.current.root;
          }),
        };
      case "read-document":
        return {
          type: "document",
          value: readRichDocument(this.#presented().current.root.childNodes),
        };
      case "checkpoint-html":
        if (action.standalone)
          return {
            type: "string-task",
            value: this.#owner.flush().then((snapshot) => {
              this.#check();
              return richStandaloneHtml(snapshot.current.root, (color) =>
                Array.from(this.services.color(color)),
              );
            }),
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
      case "load-tree":
        return {
          type: "string-task",
          value: this.#owner.loadTree(action.root).then((snapshot) => {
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
      case "receive-tree": {
        const current = this.#presented();
        return {
          type: "string-task",
          value: this.#owner
            .apply({
              session: this.#owner.session,
              baseRevision: current.state.revision,
              command: {
                type: "receive-tree",
                root: action.root,
                ...(action.adoptEquivalentStructure ? { adoptEquivalentStructure: true } : {}),
              },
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
          value: richRenderedText(this.#presented().presentation.root, isRichEmbed),
        };
      case "read-length":
        return { type: "number", value: this.#presented().state.text.length };
      case "read-selection":
        this.#presented();
        return { type: "selection", value: this.#selection() };
      case "set-selection": {
        const snapshot = this.#presented();
        void this.#observe(
          this.#owner.selectText(snapshot.state.text, {
            anchor: action.selection.from,
            focus: action.selection.to,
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
      case "tab":
        return { type: "boolean", value: this.#tab(action.backward) };
      case "text-color":
        this.#presented();
        void this.#observe(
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
            action.text || action.html
              ? // The paste key's command (one normalization for both).
                this.#apply({
                  type: "paste",
                  range,
                  content: action.html
                    ? { type: "html", html: action.html }
                    : { type: "paste-text", text: action.text },
                })
              : this.#presented().current.source,
          ),
        };
      }
      case "read-selected-embed": {
        this.#objectTable();
        const id = this.#selectedObject;
        return { type: "embed", value: id ? this.#objectInfo(id) : null };
      }
      case "select-embed":
        this.#objectTable();
        this.#selectedObject =
          action.embedId !== null && this.#objectNode(action.embedId) ? action.embedId : null;
        this.#publishObjectGeometry();
        this.services.invalidate();
        return null;
      case "read-embed-rect":
        return { type: "rect", value: this.#objectInfo(action.embedId)?.rect ?? null };
      case "read-embed-layout": {
        const found = this.#objectNode(action.embedId);
        const float = found ? richEmbedPlacement(found.node).float : "none";
        return { type: "string", value: float === "none" ? "inline" : float };
      }
      case "read-embed-attribute":
        return {
          type: "nullable-string",
          value: this.#objectNode(action.embedId)?.node.attributes[action.name] ?? null,
        };
      case "replace-embed":
        return {
          type: "nullable-string-task",
          value: this.#replaceObject(action.embedId, action.html),
        };
      case "remove-embed":
        return { type: "string-task", value: this.#removeObject(action.embedId) };
      case "set-embed-layout":
        return { type: "string-task", value: this.#layoutObject(action.embedId, action.layout) };
      case "set-highlights": {
        const snapshot = this.#presented();
        if (!action.ranges.length) {
          this.#find = null;
          this.services.invalidate();
          return null;
        }
        // Validation copies the ranges; caller order keeps the active index.
        richReplacementRanges(action.ranges, snapshot.state.text.length);
        this.#find = {
          ranges: action.ranges.map((range) => ({ ...range })),
          active: action.activeIndex,
          text: snapshot.state.text,
        };
        this.services.invalidate();
        return null;
      }
      case "clear-highlights":
        this.#find = null;
        this.services.invalidate();
        return null;
      case "reveal-highlight": {
        const find = this.#find;
        const range = find?.ranges[action.index];
        if (!find || !range) return null;
        find.active = action.index;
        this.command({ type: "set-selection", selection: range });
        this.services.invalidate();
        return null;
      }
      case "set-editable":
        this.#editable = action.editable;
        this.services.invalidate();
        return null;
      case "export-pdf":
        return { type: "bytes-task", value: this.#exportPdf(action.page) };
      // The renderer answers these with its own focus and geometry.
      case "focus":
      case "read-host-rect":
      case "read-offset-at":
        throw new Error(`Rich text "${action.type}" belongs to the renderer`);
    }
    const unhandled: never = action;
    throw new Error(`Rich text action is not handled: ${JSON.stringify(unhandled)}`);
  }

  #prepareLayout(
    root: RichTextTreeNode,
    width: number,
    color: (value: ThemeColor) => InputColor,
    signal: AbortSignal,
    look: RichTextProfileLook = this.services.look,
  ) {
    const { services } = this;
    const context = `${this.#themeKey()}:${String(services.text.fontRevision)}:${String(services.text.measurementRevision)}`;
    if (context !== this.#cacheContext) {
      this.#paragraphCache.dispose();
      this.#cacheContext = context;
    }
    return prepareSkiaRichProfile(
      {
        editingLayoutAsync: (request) =>
          services.text.richEditingLayout(() => services.invalidate(), request),
        resolveFontFamily: (name) => services.text.resolveFontFamily(name),
        fontFamilies: (role) => services.text.fontFamilies(role),
        fontMetrics: (...args) => services.text.fontMetrics(...args),
      },
      root,
      width,
      { color, icon: () => this.#unsupportedIcon() },
      signal,
      {
        svg: (source) => this.#art(source),
        image: (bytes) => this.#picture(bytes),
        read: async (path, signal) => {
          if (!services.readAsset) throw new Error("Native rich objects need an asset reader");
          return new TextDecoder().decode(await services.readAsset(path, signal));
        },
      },
      look,
      color === services.color ? this.#paragraphCache : undefined,
    );
  }

  /** The document as it lays out now, drawn at twice its size on white and
   * cut into letter pages (`pdf-image-pages.ts`), as the browser renderer's
   * raster export cuts its picture. One page is drawn and encoded per task,
   * so a long document never holds the desktop for its whole length; the
   * picture is leased, so an edit meanwhile does not change what prints. */
  async #exportPdf(page?: PdfPageSetup): Promise<Uint8Array> {
    await this.#owner.flush();
    this.#check();
    if (page) return this.#printPdf(page);
    const picture = this.#surface.documentPicture();
    if (!picture) throw new Error("Rich PDF export requires a presented layout");
    try {
      return pdfFromImagePages(await this.#pdfPages(picture, page), page);
    } finally {
      picture.release();
    }
  }

  /** A print: the presented document laid out again at its width in ink on
   *  paper (theme colours through `printPalette`; a colour the document
   *  chose prints as chosen), as the browser's print sheet re-points its
   *  tokens, then cut into the print's pages. */
  async #printPdf(page: PdfPageSetup): Promise<Uint8Array> {
    const { look } = this.services;
    const root = this.#presented().presentation.root;
    // Laid out at the page's width, in the profile's printed type with no
    // padding, as the browser prints (the profile's print sheet).
    const layout = await this.#prepareLayout(
      root,
      pdfPrintableWidth(page),
      this.services.printColor.bind(this.services),
      new AbortController().signal,
      look.print
        ? {
            ...look,
            size: look.print.size,
            lineHeight: look.print.lineHeight,
            padding: { top: 0, right: 0, bottom: 0, left: 0 },
          }
        : look,
    );
    try {
      this.#check();
      layout.assertExportable();
      const picture = {
        width: layout.width,
        height: layout.height,
        draw: (
          canvas: SkiaCanvas,
          x: number,
          y: number,
          visible: { readonly top: number; readonly bottom: number },
        ) => {
          layout.drawBackground(this.services.kit, canvas, x, y, visible);
          layout.draw(canvas, x, y, visible, this.services.kit);
        },
        release: () => {},
        ready: (visible: { top: number; bottom: number }) => layout.paintReady(visible),
        unbreakable: layout.unbreakable(),
      };
      return pdfFromImagePages(await this.#pdfPages(picture, page), page);
    } finally {
      layout.dispose();
    }
  }

  async #pdfPages(
    picture: NonNullable<ReturnType<SkiaRichSurface["documentPicture"]>> & {
      /** Spans a page must not end inside (a print's lines). */
      readonly unbreakable?: readonly { readonly top: number; readonly bottom: number }[];
    },
    page?: PdfPageSetup,
  ): Promise<PdfImagePage[]> {
    const scale = 2;
    const width = Math.max(1, Math.ceil(picture.width * scale));
    const height = Math.ceil(picture.height * scale);
    const { kit } = this.services;
    const pages: PdfImagePage[] = [];
    const spans = (picture.unbreakable ?? []).map(({ top, bottom }) => ({
      top: top * scale,
      bottom: bottom * scale,
    }));
    for (const slice of pdfPageSlices(width, height, page, spans)) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      this.#check();
      const rows = Math.max(1, slice.height);
      const surface = kit.MakeSurface(width, rows);
      if (!surface) throw new Error("Rich PDF export could not make a raster surface");
      try {
        const canvas = surface.getCanvas();
        canvas.scale(scale, scale);
        canvas.translate(0, -slice.top / scale);
        const visible = {
          top: slice.top / scale,
          bottom: (slice.top + rows) / scale,
        };
        const started = performance.now();
        for (;;) {
          this.#check();
          this.services.text.beginFrame();
          await awaitEditingGeometry(() => {
            canvas.clear(kit.WHITE);
            picture.draw(canvas, 0, 0, visible);
          }, this.#geometryLifetime.signal);
          if (picture.ready(visible)) break;
          if (performance.now() - started > 5000)
            throw new Error("Rich PDF paragraph tiles are unavailable");
          await new Promise((resolve) => setTimeout(resolve, 16));
        }
        surface.flush();
        const image = surface.makeImageSnapshot();
        try {
          const jpeg = image.encodeToBytes(kit.ImageFormat.JPEG, 92);
          if (!jpeg) throw new Error("Rich PDF page could not be encoded");
          pages.push({ jpeg, width, height: rows });
        } finally {
          image.delete();
        }
      } finally {
        surface.dispose();
      }
    }
    return pages;
  }

  /** The text position at a point in the renderer's coordinates (where
   *  pointer samples arrive), or null outside the presented text. */
  offsetAt(x: number, y: number): number | null {
    this.#check();
    const snapshot = this.#owner.presented;
    if (!snapshot || this.#refusal) return null;
    const viewport = this.#viewport;
    if (x < viewport.left || x >= viewport.right || y < viewport.top || y >= viewport.bottom)
      return null;
    const hit = this.#surface.paintGeometry(() => this.#surface.hitAt(x, y), null);
    if (!hit) return null;
    if (hit.revision !== snapshot.state.revision) return null;
    return this.#offsetOf(snapshot.presentation.root, hit.point);
  }

  /** Tab in the document (`rich-tab-target.ts`): a list item indents, a
   * table cell moves on to the next. False leaves Tab to focus traversal. */
  #tab(backward: boolean): boolean {
    const snapshot = this.#presented();
    if (this.#composing) return false;
    const target = richTabTarget(snapshot.presentation.root, snapshot.selection, backward);
    if (!target) return false;
    if (target.kind === "list") {
      if (!this.#editable) return false;
      this.#format(backward ? "outdent" : "indent");
      return true;
    }
    const html = snapshot.presentation.html;
    void this.#observe(
      this.#owner.selectFromHost((value) => {
        return promiseFrom(() => {
          if (value.presentation.html !== html) throw new Error("Rich tab outlived its document");
          return target.selection;
        });
      }),
    );
    return true;
  }

  /** An object's span in the presented document, for an owner command. */
  #objectRange(id: string): { readonly from: number; readonly to: number } {
    this.#requireEditable();
    const found = this.#objectNode(id);
    if (!found) throw new Error("Rich object identity is stale");
    const from = this.#offsetOf(this.#presented().presentation.root, {
      path: found.path,
      offset: 0,
    });
    if (from === null) throw new Error("Rich object has no document span");
    return { from, to: from + 1 };
  }

  /** The id of the object now at an offset, in the presentation on screen. */
  #objectIdAt(from: number): string | null {
    const root = this.#presented().presentation.root;
    for (const { path } of this.#surface.objectBoxes()?.boxes ?? [])
      if (this.#offsetOf(root, { path, offset: 0 }) === from) return this.#objectId(path);
    return null;
  }

  /** Run an object command whose result is the object now at `from`,
   * selected when `select` is set; geometry reports wait until it settles. */
  async #objectCommand(
    run: () => Promise<boolean>,
    from: number,
    select: boolean,
  ): Promise<string | null> {
    this.#objectCommands++;
    try {
      if (!(await run())) return null;
      this.#check();
      const current = this.#objectIdAt(from);
      if (!current) throw new Error("Rich object command has no presented object");
      if (select) this.#selectedObject = current;
      return current;
    } finally {
      this.#objectCommands--;
      if (!this.#disposed) this.#publishObjectGeometry();
    }
  }

  async #replaceObject(id: string, html: string): Promise<string | null> {
    const range = this.#objectRange(id);
    // As in the browser, the replacement is not selected: the caller selects it.
    return this.#objectCommand(
      async () => {
        const before = this.#presented().state.revision;
        const result = await this.#owner.apply({
          session: this.#owner.session,
          baseRevision: before,
          command: { type: "replace-embed", html, range },
        });
        return result.state.revision !== before;
      },
      range.from,
      false,
    );
  }

  async #removeObject(id: string): Promise<string> {
    const range = this.#objectRange(id);
    const result = await this.#owner.apply({
      session: this.#owner.session,
      baseRevision: this.#presented().state.revision,
      command: {
        type: "replace",
        label: "Delete object",
        range,
        content: { type: "text", text: "" },
      },
    });
    this.#check();
    return result.current.source;
  }

  async #layoutObject(id: string, layout: "left" | "right" | "inline"): Promise<string> {
    const range = this.#objectRange(id);
    const current = await this.#objectCommand(
      async () => {
        await this.#owner.apply({
          session: this.#owner.session,
          baseRevision: this.#presented().state.revision,
          command: { type: "set-embed-layout", layout, range },
        });
        return true;
      },
      range.from,
      true,
    );
    if (current === null) throw new Error("Rich layout command did not complete");
    return current;
  }

  #format(command: RichTextFormatCommand, value?: string): void {
    this.#presented();
    if (command === "copy" || command === "cut") {
      this.#copy(command === "cut");
      return;
    }
    const work = this.#owner.format(command, value);
    void this.#observe(
      work.then(() => {
        this.#check();
        this.#input(richFormatInputType(command));
      }),
    );
  }

  #ranges(values: readonly RichTextRange[]): Promise<RichTextRange[]> {
    return promiseFrom(() => {
      this.#check();
      this.#requireEditable();
      return richReplacementRanges(values, this.#presented().state.text.length);
    });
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
    const map = buildOffsetMap(root, { isEmbed: (node) => isRichEmbed(node as RichTextTreeNode) });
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
      if (!node) continue;
      if (node.nodeType !== 1 || node.tagName !== "A") continue;
      const span = map.spanOf(node);
      const text = (value: RichTextTreeNode): string =>
        value.nodeType === 3 ? (value.data ?? "") : value.childNodes.map(text).join("");
      return {
        from: span?.start ?? at,
        to: span?.end ?? at,
        href: propertyAt(node.attributes, "href") ?? "",
        text: text(node),
      };
    }
    return null;
  }

  dispose(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    this.#disposed = true;
    this.#geometryLifetime.abort(this.#retired);
    this.#blink.dispose();
    return this.#surface.dispose().finally(() => {
      this.#paragraphCache.dispose();
      for (const document of this.#arts.values()) document.delete();
      this.#arts.clear();
      for (const document of this.#pictures.values()) document.delete();
      this.#pictures.clear();
    });
  }
}
