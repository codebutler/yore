import { documentSaves, holdsDocument } from "../../sdk/system/documents/saves.ts";
import type { FileBase } from "../../sdk/system/files.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Slide's app policy.  The stage is a public Slide widget: this module owns
// the persisted stack, history, links, dialogs, collaboration and saving, but
// never reaches through the widget for a DOM node.  The renderer turns the
// value document into the visible card surface and reports semantic events.

import {
  Menu,
  Box,
  Button,
  Color,
  ColorPicker,
  Input,
  Select,
  Slide,
  Slider,
  CodeEditor,
  signal,
  computed,
  foregroundColor as fg,
  type DesignChange,
  type EditOperation,
  nudgeDesignItems,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { SlideTextEdit, SlideLayer } from "../../sdk/gui/toolkit.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { slideContextMenu, slideTextContextMenu } from "./context-menu.ts";
import { createHistory, type HistoryLabel } from "../../sdk/lib/history.ts";
import { markDocumentEdited, setDocumentTyping, type DocWin } from "../../sdk/system/documents.ts";
import { isWritablePath, readBlob, readById, writeById } from "../../sdk/system/files.ts";
import { openClipartPicker } from "../../sdk/lib/clipart.ts";
import { confirmDialog, openFileDialog } from "../../sdk/system/dialog.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { executeLink } from "./link.ts";
import { foldRegions, outline, separatorLines } from "../../sdk/wren/outline.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import { wrenEditorPrefs } from "../../sdk/wren/language/editor-prefs.ts";
import { wireCodeLanguage } from "../../sdk/wren/language/editor.ts";
import { referencesPopover } from "../../sdk/wren/language/refactor-view.ts";
import { problemsSummary } from "../../sdk/wren/language/problems-view.ts";
import { editorEdits } from "../../sdk/wren/language/edits.ts";
import { goToDefinition } from "../../sdk/wren/language/declaration-window.ts";
import { openWrenHelp, wrenLibrary } from "../../sdk/wren/language/desktop.ts";
import type { HelpRef } from "../../sdk/wren/language/types.ts";
import { SCRIPT_UNIT, slideScriptProvider } from "./script-language.ts";
import {
  addBackgroundAfter,
  addCardAfter,
  assignBg,
  bgForCard,
  deleteCard as modelDeleteCard,
  duplicateCard as modelDuplicateCard,
  newObject,
  parseStack,
  resizeStack,
  serializeStack,
  TRANSITIONS,
} from "./model.ts";
import {
  createSlideItemsOf,
  mapSlideDocument,
  slideAuthorKeyCommand,
  slideModelSelectionId,
  slideObjectSurfaceId,
  parseSlideObjectSurfaceId,
} from "./slide-adapter.ts";
import type { SlideBackground, SlideCard, SlideLink, SlideObj, SlideStack } from "./slide-types.ts";
import {
  SAVE_DEBOUNCE_MS,
  slideObjectName,
  slideObjectsName,
  stripSlideNav,
  truncate,
  UNDO_MAX,
} from "./slide-model.ts";
import type { SlideViewHandle } from "./view.ts";
import { measureImage } from "../../sdk/system/canvas.ts";
import {
  createWindowInstanceKey,
  type WindowRevertOptions,
} from "../../sdk/system/windows/state.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import type { ScriptSession } from "./script.ts";
import { environmentOf, mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { itemAt } from "../../sdk/std/array.ts";
import type { ShareInfo } from "../../sdk/net/yorelink/share.ts";

export type SlideWin = DocWin;

export interface SlideShareModule {
  isSharing(entry: SlideEntry): boolean;
  pushLocal(entry: SlideEntry): Promise<void>;
  stopSharing(entry: SlideEntry): Promise<void>;
}

export type SlideShareInfo = Pick<ShareInfo, "open" | "toggle" | "update" | "close">;

export interface SlideEntry {
  win: SlideWin;
  view: SlideViewHandle;
  driver: SlideDriver | null;
  id: string | null;
  path: string | null;
  stack: SlideStack | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  editLayer: "card" | "bg";
  isPeer: boolean;
  history: ReturnType<typeof createHistory> | null;
  shareMod: SlideShareModule | null;
  shareInfo: SlideShareInfo | null;
  unfollow: (() => void) | null;
  goto: (i: number) => void;
  applyCollab?: () => Promise<void>;
  /** Commit an in-progress stroke before the stack underneath it changes. */
  endPaint?: () => void;
  /** Commit in-place text before the stack underneath it changes. */
  endText?: () => void;
  updateStatusLabel?: () => void;
  playState: { stop: () => void } | null;
  ready?: Promise<unknown>;
}

export const slideWindowInstanceKey = createWindowInstanceKey<SlideEntry>("slide");

export interface SlideDriver {
  ready: Promise<void>;
  gotoCard(index: number): void;
  updateStatusLabel(): void;
  scheduleSave(): void;
  flushSave(): Promise<unknown> | undefined;
  /** Finish an open text edit or paint stroke, into the stack. */
  endEditing(): void;
  /** Shows the stack as its file has it now. */
  revert(options?: WindowRevertOptions): Promise<void>;
  newCard(): void;
  newBackground(): void;
  duplicateCard(): void;
  deleteCard(): Promise<void> | undefined;
  prev(): void;
  next(): void;
  setTool(tool: string): void;
  /** Peer authoring follows the YoreLink session. Hosts stay editable. */
  setAuthorEditable(editable: boolean): void;
  toggleLayer(): void;
  insertClipart(): void;
  setPaintTool(tool: string): void;
  setPaintColor(hex: string): void;
  setPaintSize(size: number): void;
  openJumpMenu(bounds: { left: number; bottom: number }): void;
  startPlay(): void;
  startPresentation(): void;
  stopPresentation(): void;
  /** Eagerly stop both playback modes, then join pending controller work. */
  disposeScripts(): Promise<void>;
  /** Print the stack, one card to a page. */
  print(): void;
  applyCollab(): Promise<void>;
}

function layerOf(entry: SlideEntry, layer: SlideLayer): SlideCard | SlideBackground {
  const stack = entry.stack;
  if (!stack) throw new TypeError("Slide stack is not ready");
  const card = stack.cards[stack.current];
  if (!card) throw new Error(`Slide stack has no card at index ${String(stack.current)}`);
  return layer === "background" ? bgForCard(stack, card) : card;
}

function normalizedObjectId(id: unknown): string {
  return typeof id === "string" ? id : "object";
}

function objectOf(
  entry: SlideEntry,
  id: string,
  layer = entry.editLayer === "bg" ? "background" : "card",
) {
  const parsed = parseSlideObjectSurfaceId(id);
  if (parsed) {
    const { objects } = layerOf(entry, parsed.layer);
    const isMeant = (object: SlideObj) => normalizedObjectId(object.id) === parsed.objectId;
    const object = itemAt(objects, parsed.index);
    if (object && isMeant(object)) return object;
    // Somebody else may have deleted an object before it since.
    return objects.find(isMeant);
  }
  return layerOf(entry, layer as SlideLayer).objects.find((object) => object.id === id);
}

function applyRuns(target: SlideObj, edit: SlideTextEdit): void {
  target.content = edit.text;
  const rich = edit.runs.map((run) => ({
    text: run.text,
    b: !!run.bold,
    i: !!run.italic,
    u: !!run.underline,
  }));
  if (edit.runs.some((run) => run.bold || run.italic || run.underline)) target.rich = rich;
  else delete target.rich;
}

/** Card-label menu. Navigation stays available to a read-only peer. Assigning
 *  a background and changing the entering transition write the shared deck, so
 *  those rows are disabled and their actions no-op while `editable` is false
 *  — including a session that drops after the menu has already opened. */
export function jumpMenuItems(
  stack: SlideStack,
  editable: () => boolean,
  commands: {
    goto: (index: number) => unknown;
    assignBackground: (bgId: string) => void;
    setTransition: (id: string) => void;
  },
): Menu[] {
  const items: Menu[] = stack.cards.map((card, index) => {
    const firstText = card.objects.find((object) => object.kind === "text" && object.content);
    const hint = firstText ? ` — ${truncate(firstText.content, 30)}` : "";
    return new Menu(`Card ${String(index + 1)}${hint}`)
      .indicator("radio")
      .checked(index === stack.current)
      .onClick(() => commands.goto(index));
  });
  if (stack.backgrounds.length > 1) {
    const currentCard = itemAt(stack.cards, stack.current);
    const backgroundItems = stack.backgrounds.map((background, index) => {
      const count = stack.cards.filter((card) => card.bgId === background.id).length;
      return new Menu(
        `Background ${String(index + 1)} (${String(count)} card${count === 1 ? "" : "s"})`,
      )
        .indicator("radio")
        .checked(background.id === currentCard?.bgId)
        .enabled(editable())
        .onClick(() => {
          if (!editable()) return;
          commands.assignBackground(background.id);
        });
    });
    items.push(new Menu().separator());
    items.push(
      new Menu(`Background of Card ${String(stack.current + 1)}`).replaceItems(backgroundItems),
    );
  }
  const currentCard = itemAt(stack.cards, stack.current);
  const transitionItems = TRANSITIONS.map((transition) =>
    new Menu(transition.label)
      .indicator("radio")
      .checked((currentCard?.transition || "none") === transition.id)
      .enabled(editable())
      .onClick(() => {
        if (!editable()) return;
        commands.setTransition(transition.id);
      }),
  );
  items.push(new Menu().separator());
  items.push(
    new Menu(`Transition entering Card ${String(stack.current + 1)}`).replaceItems(transitionItems),
  );
  return items;
}

export function createSlideDriver(host: Slide, entry: SlideEntry): SlideDriver {
  const author = entry.view.author;
  const itemsOf = createSlideItemsOf();
  // Card delete / shape / button editors are all about the deck in THIS
  // window, so they open as sheets on it.
  let tool = "pointer";
  // Peers start read-only. y-session's connecting / disconnected states have
  // no verified host; authoring turns on only from setAuthorEditable(true).
  let authorEditable = !entry.isPeer;
  const canAuthor = () => authorEditable;
  entry.view.setAuthoringEnabled(authorEditable);
  // Undo and Redo reach the author surface as standard editing commands. What
  // the surface offers depends on state that is not a signal (the session
  // gate, Play, Present), so sync() and the history tell it to ask again.
  let editVersion = 0;
  const editTick = signal(0);
  let paintTool = "pencil";
  // The brush keeps the Color itself, so a theme colour is resolved when each
  // stroke starts and follows the accent and mode.
  let paintColor = Color.hex("#000000");
  let paintSize = 1;
  // Flagged author view only: the text object being edited in place.
  let editingId: string | null = null;
  let hostPresent = false;
  /** While set, an editor commit (leaving interact mode) is discarded. */
  let suppressTextEdit = false;
  const retirement = new AsyncRetirement();
  let scriptsRetiring = false;
  let scriptGeneration = 0;
  let scriptDisposal: Promise<void> | undefined;
  let playScripts: ScriptSession | null = null;
  let playScriptsPromise: Promise<ScriptSession> | null = null;
  let presentationScripts: ScriptSession | null = null;
  let presentationScriptsPromise: Promise<ScriptSession> | null = null;
  let presentationActive = false;
  // The hidden play host stays in present mode unless sync tells it to leave.

  // Only a commit changes the brush. Previewing a hovered swatch would make
  // the colour the user backed out of the one a stray stroke used.
  const paintColorInput = new ColorPicker(paintColor)
    .w(28)
    .h(22)
    .onChange((change) => {
      if (change.phase !== "commit") return;
      paintColor = change.value;
      sync();
    });
  entry.view.paintColorHost.child(paintColorInput);

  function selectCreated(layer: SlideLayer, object: SlideObj): void {
    const index = layerOf(entry, layer).objects.lastIndexOf(object);
    if (index < 0) return;
    author.selection.set([slideObjectSurfaceId(layer, index, normalizedObjectId(object.id))]);
  }

  function sync(): void {
    editTick.set(++editVersion);
    entry.view.setEditingText(editingId !== null);
    if (!entry.isPeer) setDocumentTyping(entry.win, editingId !== null);
    const stack = entry.stack;
    if (!stack) return;
    // The player is only visible while Play is on; feeding it during
    // authoring would re-render a hidden card on every sync. Leaving present
    // mode once Play stops drops its focus so arrow keys go back to the author.
    const playing = !!entry.playState;
    if (playing) {
      host.document(mapSlideDocument(stack)).activeCard(stack.current).mode("present");
      hostPresent = true;
    } else if (hostPresent) {
      host.mode("author").blur();
      hostPresent = false;
    }
    // Play hides the author root. Rebuilding it on every card change is wasted
    // work; stop() calls sync() again once that view is visible.
    if (!entry.playState) {
      const layer = entry.editLayer === "bg" ? "background" : "card";
      const items = itemsOf(stack, layer, { locked: !canAuthor() });
      let activeTool: Parameters<typeof author.update>[0]["tool"];
      if (!canAuthor()) activeTool = { kind: "pointer" };
      else if (editingId && tool === "pointer" && items.some((item) => item.id === editingId))
        activeTool = { kind: "interact", id: editingId };
      else if (tool === "paint") {
        const paintItem = items.find((item) => item.kind === "paint" && item.layer === layer);
        if (!paintItem) throw new Error("Slide paint surface is missing");
        activeTool = { kind: "interact", id: paintItem.id };
      } else if (tool === "pointer") activeTool = { kind: "pointer" };
      else activeTool = { kind: "create", token: tool };
      author.update({
        size: { width: stack.width, height: stack.height },
        items,
        layer,
        tool: activeTool,
        paintTool: paintTool as
          | "pencil"
          | "brush"
          | "eraser"
          | "line"
          | "rect"
          | "ellipse"
          | "fill",
        paintColor,
        paintSize,
        resizable: authorEditable,
      });
    }
    entry.view.setActiveTool(tool);
    entry.view.setActivePaintTool(paintTool);
    entry.view.setPaintActive(tool === "paint");
    entry.view.setPlayActive(!!entry.playState);
    entry.view.setBgActive(entry.editLayer === "bg");
    applyAuthoringGate();
    updateStatusLabel();
  }

  // The Card commands and the palette follow the session gate, Play and the
  // fullscreen Present. The history is off during Play and Present too, so
  // the document window is told to read its Undo and Redo again.
  function applyAuthoringGate(): void {
    entry.view.setAuthoringEnabled(authorEditable && !entry.playState && !presentationActive);
    entry.history?.refresh();
  }

  function setAuthorEditable(editable: boolean): void {
    if (authorEditable === editable) return;
    authorEditable = editable;
    if (!editable) {
      // Drop an open edit instead of publishing it into a read-only session.
      tool = "pointer";
      author.selection.set([]);
      abandonTextEdit();
    }
    sync();
  }

  function updateStatusLabel(): void {
    const stack = entry.stack;
    if (!stack) return;
    entry.view.setCardLabel(`Card ${String(stack.current + 1)} of ${String(stack.cards.length)}`);
    entry.view.setCardCount(stack.cards.length);
    entry.view.setLayerChip(entry.editLayer === "bg" ? "Background" : "");
    entry.updateStatusLabel = updateStatusLabel;
  }

  function scheduleSave(): void {
    if (entry.shareMod?.isSharing(entry)) {
      const publishing = entry.shareMod.pushLocal(entry);
      retirement.own(publishing);
    }
    if (!entry.path || !isWritablePath(entry.path)) return;
    markDocumentEdited(entry.win);
    entry.history?.commit();
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => void flushSave(), SAVE_DEBOUNCE_MS);
  }

  /** An object is being dragged or resized. */
  let isGesturing = false;
  author.surface.onGesture((phase) => {
    isGesturing = phase === "begin";
  });

  const saves = documentSaves(
    entry.win,
    (body, to) => {
      if (!entry.id) throw new TypeError("Slide document has no file id");
      return writeById(entry.id, { type: "slide", creator: "slide", body }, to);
    },
    {
      file: entry.isPeer ? null : entry.id,
      // (A show goes on with the cards it began with.)
      isBusy: () => !!editingId || isGesturing || !!entry.playState || presentationActive,
    },
  );

  function loaded(file: (FileBase & { readonly body?: unknown }) | null): void {
    if (!entry.stack) return;
    const content = serializeStack(entry.stack);
    if (entry.id && !entry.isPeer && (!file || !holdsDocument(file))) saves.unreadable(content);
    else saves.loaded(file, content);
  }

  async function revert({ ifUnedited, replacing }: WindowRevertOptions = {}): Promise<void> {
    if (ifUnedited) return showChanged(replacing);
    replacing?.();
    // Dropped, not committed: it would land on the version being shown.
    abandonTextEdit();
    const record = entry.id ? await readById(entry.id).catch(() => null) : null;
    entry.stack = parseStack(typeof record?.body === "string" ? record.body : "");
    loaded(record);
    gotoCard(entry.stack.current);
    entry.history?.sync();
  }

  /** Shows the file as another program left it, on the card in view, if the
   *  user has not gone on and it holds a stack. */
  async function showChanged(replacing: WindowRevertOptions["replacing"]): Promise<void> {
    if (!entry.stack || !entry.id) return;
    const shown = serializeStack(entry.stack);
    const record = await readById(entry.id);
    if (!record.body) return;
    if (!holdsDocument(record)) throw new TypeError("The file holds no stack");
    // A stroke on its way is an edit too. (What was edited is saved in a
    // moment, and that asks whose version stays.)
    endPainting();
    if (serializeStack(entry.stack) !== shown) {
      if (!entry.saveTimer) scheduleSave();
      return;
    }
    const next = parseStack(record.body);
    next.current = Math.min(entry.stack.current, next.cards.length - 1);
    const isSame = serializeStack(next) === shown;
    if (!isSame) {
      if (replacing?.() === false) return;
      entry.stack = next;
    }
    loaded(record);
    if (isSame) return;
    gotoCard(next.current, false);
    entry.history?.sync();
  }

  function flushSave(): Promise<unknown> | undefined {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!entry.id || !entry.stack || !entry.path || !isWritablePath(entry.path)) return;
    return saves.save(serializeStack(entry.stack)).catch((error: unknown) => {
      console.error("[slide] save failed:", error);
    });
  }

  // `label` names the history step this change records (the History panel).
  function changed(label?: HistoryLabel): void {
    sync();
    if (label) entry.history?.labelNext(label);
    scheduleSave();
  }
  // Name the step a card change is about to record through gotoCard's save.
  function labelNext(label: HistoryLabel): void {
    entry.history?.labelNext(label);
  }

  // Finish an open stroke while `stack.current` still names the card being
  // painted. Card switches, undo, and collab replace that card and then
  // dispose the canvas; a commit from that dispose would stamp the stroke
  // onto the destination. Switching the tool off deactivates the live layer,
  // but the patch that commits the stroke is applied only when the surface
  // flushes — do that before this function returns, and skip history so an
  // undo restore is not recorded twice.
  let finishingStroke = false;
  function endPainting(): void {
    if (!entry.stack || tool !== "paint" || finishingStroke) return;
    finishingStroke = true;
    const keep = tool;
    const surface = author.surface;
    tool = "pointer";
    try {
      sync();
      surface.flush();
      // The paint handlers skip changed() so undo does not record this twice.
      // Collab still has to publish the card before a remote replace reads Yjs.
      if (entry.shareMod?.isSharing(entry)) {
        const publishing = entry.shareMod.pushLocal(entry);
        retirement.own(publishing);
      }
    } finally {
      tool = keep;
      finishingStroke = false;
    }
  }

  // End an in-place text edit NOW: the content commits when `editing` leaves
  // it, and the flush delivers that edit before the caller retires the item.
  function endTextEdit(): void {
    if (!editingId) return;
    editingId = null;
    sync();
    author.surface.flush();
  }

  // Leave the edit without applying it. The surface still commits on the way
  // out; that report is ignored so it cannot be written into a stack the
  // caller is about to replace.
  function abandonTextEdit(): void {
    if (!editingId) return;
    suppressTextEdit = true;
    try {
      editingId = null;
      sync();
      author.surface.flush();
    } finally {
      suppressTextEdit = false;
    }
  }

  function gotoCard(index: number, save = true): void {
    endTextEdit();
    endPainting();
    const stack = entry.stack;
    if (!stack) return;
    stack.current = Math.max(0, Math.min(Math.floor(index), stack.cards.length - 1));
    author.selection.set([]);
    sync();
    if (save) scheduleSave();
  }

  function setTool(next: string): void {
    if (!canAuthor()) return;
    if (!["pointer", "text", "button", "image", "shape", "paint"].includes(next)) return;
    endTextEdit();
    tool = next;
    if (next !== "pointer") {
      author.selection.set([]);
    }
    sync();
  }

  function observeDetachedInsertion(completion: Promise<void>, label: string): void {
    void completion.catch(async (error: unknown) => {
      try {
        const logger: { error(...args: unknown[]): unknown } = console;
        await Promise.resolve(logger.error(label, error));
      } catch {
        // Diagnostics cannot create another detached rejection.
      }
    });
  }

  function applyDesignChange(change: DesignChange): void {
    if (!entry.stack || entry.playState || !canAuthor()) return;
    const layer = entry.editLayer === "bg" ? "background" : "card";
    let label: string;
    if (change.type === "create") {
      if (change.token === "image") {
        const owner = mountedEnvironmentOf(entry.win);
        const insertion = insertImage(layer, change.x, change.y);
        if (owner) owner.retirement.own(insertion);
        else observeDetachedInsertion(insertion, "[slide] image insertion failed:");
        return;
      }
      if (change.token !== "text" && change.token !== "button" && change.token !== "shape") return;
      const object = newObject(change.token, {
        x: change.x,
        y: change.y,
        ...(change.dragged ? { w: change.width, h: change.height } : {}),
      }) as SlideObj;
      object.w = Math.max(1, Math.min(object.w, entry.stack.width - object.x));
      object.h = Math.max(1, Math.min(object.h, entry.stack.height - object.y));
      layerOf(entry, layer).objects.push(object);
      setTool("pointer");
      selectCreated(layer, object);
      label = `New ${slideObjectName(object)}`;
    } else if (change.type === "move") {
      const moved = change.ids
        .map((id) => objectOf(entry, id, layer))
        .filter((object): object is SlideObj => !!object);
      label = `Move ${slideObjectsName(moved)}`;
      for (const id of change.ids) {
        const object = objectOf(entry, id, layer);
        if (object) {
          object.x += change.dx;
          object.y += change.dy;
        }
      }
    } else {
      const remainingKind: unknown = change.type;
      if (remainingKind !== "resize") return;
      const object = objectOf(entry, change.id, layer);
      if (!object) return;
      Object.assign(object, { x: change.x, y: change.y, w: change.width, h: change.height });
      label = `Resize ${slideObjectName(object)}`;
    }
    changed(label);
  }

  {
    author.surface.onChange(applyDesignChange).onActivate((id) => {
      if (!canAuthor() || !id) return;
      const layer = entry.editLayer === "bg" ? "background" : "card";
      const object = objectOf(entry, id, layer);
      if (object?.kind === "shape") void editShape(id, layer);
      else if (object?.kind === "button") void editButton(id, layer);
      else if (object?.kind === "text" && tool === "pointer") {
        editingId = id;
        sync();
      }
    });
    // A press on the artboard outside the edited object ends the edit; the
    // content commits when `editing` leaves it, and reports through onTextEdit.
    author.surface.onDismiss(() => {
      if (!editingId) return;
      editingId = null;
      sync();
    });
    author.onTextEdit((layer, edit) => {
      if (suppressTextEdit || !canAuthor()) return;
      // editingId is a DesignSurface key; the edit reports the model id.
      if (editingId && slideModelSelectionId(editingId) === edit.id) editingId = null;
      const object = objectOf(entry, edit.id, layer);
      if (!object || object.kind !== "text") {
        sync();
        return;
      }
      applyRuns(object, edit);
      changed("Edit Text");
    });
    entry.view.root.onKey((event) => {
      if (!entry.stack || entry.playState || presentationActive || editingId || !canAuthor())
        return;
      const command = slideAuthorKeyCommand(event);
      if (!command) return;
      const layer = entry.editLayer === "bg" ? "background" : "card";
      const target = layerOf(entry, layer);
      // Selection holds DesignSurface keys (layer, index, id), not model ids.
      const objects = author.selection
        .get()
        .map((id) => objectOf(entry, id, layer))
        .filter((object): object is SlideObj => !!object && target.objects.includes(object));
      if (!objects.length) return;
      event.preventDefault();
      const name = slideObjectsName(objects);
      const label =
        command.type === "delete"
          ? `Delete ${name}`
          : command.resize
            ? `Resize ${name}`
            : `Nudge ${name}`;
      if (command.type === "delete") {
        target.objects = target.objects.filter((object) => !objects.includes(object));
        author.selection.set([]);
      } else {
        const moved = nudgeDesignItems(
          objects.map((object, index) => ({
            id: String(index),
            x: object.x,
            y: object.y,
            width: object.w,
            height: object.h,
          })),
          command.dx,
          command.dy,
          {
            snap: 1,
            min: 10,
            bounds: { x: 0, y: 0, width: entry.stack.width, height: entry.stack.height },
            ctrl: command.fine,
            shift: command.resize,
          },
        );
        for (const rect of moved) {
          const object = itemAt(objects, Number(rect.id));
          if (object)
            Object.assign(object, { x: rect.x, y: rect.y, w: rect.width, h: rect.height });
        }
      }
      changed(label);
      event.consume();
    });
    author.onPaintChange((layer, paint) => {
      if (!canAuthor()) return;
      layerOf(entry, layer).paint = paint;
      if (finishingStroke) return;
      changed({ label: "Paint stroke", icon: "paint-brush" });
    });
    // Stack Info ▸ Resize, on the Artboard's handles. The dashed outline is
    // the preview; the status bar reads the proposed size out while a drag
    // runs. A commit is one undo step and reaches YoreLink peers through the
    // stack's meta; objects keep their coordinates and clip at the new edge.
    author.onStackResize((change) => {
      entry.view.setSizeReadout(
        change.phase === "preview" ? `${String(change.width)} × ${String(change.height)}` : null,
      );
      if (change.phase !== "commit" || !canAuthor() || !entry.stack || entry.playState) return;
      endTextEdit();
      endPainting();
      if (resizeStack(entry.stack, change.width, change.height)) changed("Resize Card");
    });
  }

  async function insertImage(layer: SlideLayer, x: number, y: number): Promise<void> {
    if (!canAuthor()) return;
    const path = await openFileDialog({ kinds: ["image"], folder: "/" });
    if (!canAuthor() || !path) {
      setTool("pointer");
      return;
    }
    try {
      const blob = await readBlob(path);
      if (!canAuthor() || !entry.stack) return;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const src = `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
      const size = await imageDimensions(src);
      const stack = entry.stack;
      const w = Math.min(size.w, Math.max(1, stack.width - x));
      const h = Math.min(size.h, Math.max(1, stack.height - y));
      const object = newObject("image", {
        x: Math.max(0, x),
        y: Math.max(0, y),
        w,
        h,
        src,
      }) as SlideObj;
      layerOf(entry, layer).objects.push(object);
      setTool("pointer");
      selectCreated(layer, object);
      changed("Insert Image");
    } catch (error) {
      console.error("[slide] image insertion failed:", error);
      setTool("pointer");
    }
  }

  function insertClipart(): void {
    if (!canAuthor() || entry.playState) return;
    const owner = mountedEnvironmentOf(entry.win);
    setTool("pointer");
    const insertion = openClipartPicker(entry.win).then(async (result) => {
      if (!canAuthor() || !result || !entry.stack) return;
      const stack = entry.stack;
      const size = await imageDimensions(result.dataUrl);
      const w = Math.min(size.w, stack.width);
      const h = Math.min(size.h, stack.height);
      const object = newObject("image", {
        x: Math.round((stack.width - w) / 2),
        y: Math.round((stack.height - h) / 2),
        w,
        h,
        src: result.dataUrl,
      }) as SlideObj;
      const layer = entry.editLayer === "bg" ? "background" : "card";
      layerOf(entry, layer).objects.push(object);
      setTool("pointer");
      selectCreated(layer, object);
      changed("Insert Clipart");
    });
    if (owner) owner.retirement.own(insertion);
    else observeDetachedInsertion(insertion, "[slide] clipart insertion failed:");
  }

  function openJumpMenu(bounds: { left: number; bottom: number }): void {
    const stack = entry.stack;
    if (!stack) return;
    const currentCard = itemAt(stack.cards, stack.current);
    openMenu(
      {
        x: bounds.left,
        y: bounds.bottom,
        menu: new Menu().replaceItems(
          jumpMenuItems(stack, () => authorEditable, {
            goto: (index) => {
              gotoCard(index);
            },
            assignBackground: (bgId) => {
              assignBg(stack, stack.current, bgId);
              labelNext("Assign Background");
              gotoCard(stack.current);
            },
            setTransition: (id) => {
              if (!currentCard) return;
              currentCard.transition = id;
              labelNext("Set Transition");
              scheduleSave();
            },
          }),
        ),
      },
      desktopEnvironment(),
    );
  }

  // These actions move `stack.current` before `gotoCard` runs `endTextEdit`.
  // Finish the open editor while the current card still owns that text object;
  // a flush after the move looks the object up on the destination and drops it.
  function commitBeforeCardChange(): void {
    endTextEdit();
    endPainting();
  }
  function newCard(): void {
    if (!entry.stack || !canAuthor() || entry.playState || presentationActive) return;
    commitBeforeCardChange();
    addCardAfter(entry.stack, entry.stack.current);
    labelNext("New Card");
    gotoCard(entry.stack.current);
  }
  function newBackground(): void {
    if (!entry.stack || !canAuthor() || entry.playState || presentationActive) return;
    commitBeforeCardChange();
    addBackgroundAfter(entry.stack, entry.stack.current);
    labelNext("New Background");
    gotoCard(entry.stack.current);
  }
  function duplicateCard(): void {
    if (!entry.stack || !canAuthor() || entry.playState || presentationActive) return;
    commitBeforeCardChange();
    modelDuplicateCard(entry.stack, entry.stack.current);
    labelNext("Duplicate Card");
    gotoCard(entry.stack.current);
  }
  // The card's right-click menu: Edit and Card commands (context-menu.ts),
  // which are not toolbar buttons (gui-apps.md's toolbar rule).
  author.surface.onContextMenu((sample) => {
    if (!entry.stack || entry.playState || presentationActive || editingId) return;
    // A right-click focuses the card surface so Undo/Redo act on the document,
    // not on an inspector field the user was last in.
    author.surface.focus();
    openMenu(
      { x: sample.x, y: sample.y, menu: slideContextMenu(entry.view.root) },
      desktopEnvironment(),
    );
  });
  author.onTextContextMenu((request) => {
    if (!entry.stack || entry.playState || presentationActive || !editingId) return;
    openMenu(
      { x: request.x, y: request.y, menu: slideTextContextMenu(entry.view.root) },
      desktopEnvironment(),
    );
  });
  function deleteCard(): Promise<void> | undefined {
    if (!entry.stack || !canAuthor() || entry.playState || presentationActive) return;
    if (entry.stack.cards.length <= 1) return;
    return confirmDialog(`Delete card ${String(entry.stack.current + 1)}?`, {
      parent: entry.win,
      title: "Delete Card",
      okLabel: "Delete",
    }).then((ok) => {
      if (!ok || !canAuthor()) return;
      commitBeforeCardChange();
      const stack = entry.stack;
      if (!stack) throw new TypeError("Slide stack disappeared before deleting a card");
      modelDeleteCard(stack, stack.current);
      labelNext("Delete Card");
      const destination = entry.stack;
      if (!destination) throw new TypeError("Slide stack disappeared after deleting a card");
      gotoCard(destination.current);
    });
  }
  function toggleLayer(): void {
    if (entry.playState) return;
    endTextEdit();
    entry.editLayer = entry.editLayer === "bg" ? "card" : "bg";
    author.selection.set([]);
    sync();
  }

  async function editShape(id: string, layer: SlideLayer): Promise<void> {
    if (!canAuthor()) return;
    let object = objectOf(entry, id, layer);
    if (!object || object.kind !== "shape") return;
    const body = new Box();

    const typeRow = new Box().mB(8);
    typeRow.child(new Text("Shape").style("caption").flexCol().mB(2));
    const typeSelect = new Select([
      { value: "rect", label: "Rectangle" },
      { value: "ellipse", label: "Ellipse" },
      { value: "line", label: "Line" },
    ])
      .value(object.shape || "rect")
      .wFull();
    typeRow.child(typeSelect);
    body.child(typeRow);

    const strokeRow = new Box().mB(8);
    strokeRow.child(new Text("Stroke").style("caption").flexCol().mB(2));
    const strokeColor = new ColorPicker(Color.parse(object.stroke ?? "") ?? Color.hex("#000000"));
    const strokeWidth = new Slider(object.strokeWidth ?? 2, 1, 20).mL(8).lineAlign("middle");
    strokeRow.child(strokeColor).child(strokeWidth);
    body.child(strokeRow);

    const fillRow = new Box().mB(8);
    fillRow.child(new Text("Fill").style("caption").flexCol().mB(2));
    const hasFill = object.fill && object.fill !== "none";
    const fillSelect = new Select([
      { value: "none", label: "No fill" },
      { value: "solid", label: "Solid" },
    ]).value(hasFill ? "solid" : "none");
    const fill = object.fill;
    const fillColor = new ColorPicker(
      (hasFill && fill !== undefined && Color.parse(fill)) || Color.hex("#cccccc"),
    ).mL(8);
    fillRow.child(fillSelect).child(fillColor);
    body.child(fillRow);

    const syncFill = (): void => {
      const isLine = typeSelect.getValue() === "line";
      fillRow.setHidden(isLine);
      fillColor.display(fillSelect.getValue() === "solid" && !isLine ? "" : "none");
    };
    typeSelect.onChange(syncFill);
    fillSelect.onChange(syncFill);
    syncFill();

    if (
      !(await customDialog({
        parent: entry.win,
        title: "Shape",
        body,
        okLabel: "OK",
        cancelLabel: "Cancel",
      }).result())
    )
      return;
    // (The stack may be another since.)
    object = objectOf(entry, id, layer);
    if (!canAuthor() || object?.kind !== "shape") return;
    object.shape = typeSelect.getValue();
    // Colour text: a theme colour or a light/dark pair stays live on the card.
    object.stroke = strokeColor.getValue().toString();
    object.strokeWidth = strokeWidth.getValue() || 1;
    object.fill = fillSelect.getValue() === "solid" ? fillColor.getValue().toString() : "none";
    changed("Edit Shape");
  }

  function linkKey(link: SlideLink | null | undefined): string {
    if (!link) return "rel:next";
    if (link.kind === "rel") return `rel:${link.dir}`;
    if (link.kind === "card") return `card:${String(link.index)}`;
    return link.kind;
  }

  function parseLinkKey(key: string): SlideLink {
    if (key.startsWith("rel:")) return { kind: "rel", dir: key.slice(4) };
    if (key.startsWith("card:")) return { kind: "card", index: Number(key.slice(5)) };
    return { kind: "rel", dir: "next" };
  }

  async function editButton(id: string, layer: SlideLayer): Promise<void> {
    if (!canAuthor()) return;
    let object = objectOf(entry, id, layer);
    if (!object || object.kind !== "button") return;
    let draft = {
      label: object.label || "",
      linkKey: linkKey(object.link),
      url: object.link?.kind === "url" ? object.link.url : "",
      path: object.link?.kind === "file" ? object.link.path : "",
      script: object.link?.kind === "script" ? object.link.src : "",
    };
    for (;;) {
      const result = await runButtonDialog(draft);
      if (result.action === "cancel") return;
      if (result.action === "pickFile") {
        draft = result.draft;
        const path = await openFileDialog({ folder: "/" });
        if (path) draft.path = path;
        continue;
      }
      draft = result.draft;
      object = objectOf(entry, id, layer);
      if (!canAuthor() || object?.kind !== "button") return;
      object.label = draft.label;
      if (draft.linkKey === "url") object.link = { kind: "url", url: draft.url };
      else if (draft.linkKey === "file") object.link = { kind: "file", path: draft.path };
      else if (draft.linkKey === "script") object.link = { kind: "script", src: draft.script };
      else object.link = parseLinkKey(draft.linkKey);
      changed(`Edit ${slideObjectName(object)}`);
      return;
    }
  }

  async function runButtonDialog(draft: {
    label: string;
    linkKey: string;
    url: string;
    path: string;
    script: string;
  }): Promise<{ action: "ok" | "cancel" | "pickFile"; draft: typeof draft }> {
    const body = new Box();

    const labelRow = new Box().mB(8);
    labelRow.child(new Text("Label").style("caption").flexCol().mB(2));
    const labelInput = new Input({ bare: true }).wFull().boxBorder().value(draft.label);
    labelRow.child(labelInput);
    body.child(labelRow);

    const linkRow = new Box().mB(8);
    linkRow.child(new Text("Link to").style("caption").flexCol().mB(2));
    const stack = entry.stack;
    if (!stack) throw new TypeError("Slide stack is not ready for button links");
    const linkSelect = new Select([
      { value: "rel:next", label: "Next card" },
      { value: "rel:prev", label: "Previous card" },
      { value: "rel:first", label: "First card" },
      { value: "rel:last", label: "Last card" },
      ...stack.cards.map((_, i) => ({
        value: `card:${String(i)}`,
        label: `Card ${String(i + 1)}`,
      })),
      { value: "url", label: "Open URL…" },
      { value: "file", label: "Show file…" },
      { value: "script", label: "Run script…" },
    ])
      .value(draft.linkKey)
      .wFull();
    linkRow.child(linkSelect);
    body.child(linkRow);

    const urlRow = new Box().mB(8).setHidden();
    urlRow.child(new Text("URL").style("caption").flexCol().mB(2));
    const urlInput = new Input({ bare: true })
      .wFull()
      .boxBorder()
      .type("url")
      .placeholder("https://…")
      .value(draft.url);
    urlRow.child(urlInput);
    body.child(urlRow);

    const fileRow = new Box().mB(8).setHidden();
    fileRow.child(new Text("File").style("caption").flexCol().mB(2));
    const fileInput = new Input({ bare: true }).w("80%").boxBorder().readOnly().value(draft.path);
    const choose = new Button("Choose…");
    let pickRequested = false;
    const requestedPick = () => pickRequested;
    let acceptDialog = (): void => {};
    choose.onClick(() => {
      pickRequested = true;
      acceptDialog();
    });
    fileRow.child(fileInput).child(choose);
    body.child(fileRow);

    const scriptRow = new Box().mB(8).setHidden();
    scriptRow.child(new Text("Script (Wren)").style("caption").flexCol().mB(2));
    // A real Wren code editor, compact: highlighting, brackets, find, folds,
    // line numbers, completion; long lines scroll rather than wrap.
    const scriptInput = new CodeEditor()
      .language("wren")
      .lineNumbers()
      .doc(draft.script)
      .onChange((source) => {
        scriptSource.set(source);
        const tree = outline(source);
        scriptInput.foldRanges(foldRegions(tree)).separators(separatorLines(tree, source));
      });
    const scriptSource = signal(draft.script);
    scriptInput.foldRanges(foldRegions(outline(draft.script)));
    // Hover docs, completion and Go to Definition (F12, right-click) from the
    // shared Wren language service, over what a button script can name
    // (script-language.ts). A library class opens in a declaration window.
    const language = createWrenLanguageService({
      typing: () => wrenEditorPrefs().typing.get(),
      library: () => wrenLibrary().get(),
      provider: slideScriptProvider(() => scriptSource.get()),
    });
    const navigation = {
      app: "slide",
      service: language,
      goTo: (place: { line: number; col: number }) => {
        scriptInput.setSelection({ line: place.line, col: place.col });
        scriptInput.focus();
      },
      openHelp: (help: HelpRef) => void openWrenHelp(help, "slide"),
    };
    // No room for a References panel in this dialog: the list opens under
    // the caret. A rename is one step in the script editor's own undo.
    const code = wireCodeLanguage(scriptInput, {
      service: language,
      unit: SCRIPT_UNIT,
      window: entry.win,
      goTo: (definition) => void goToDefinition(definition, navigation),
      openHelp: navigation.openHelp,
      showReferences(result) {
        const box = scriptInput.caretBounds();
        if (!box) return;
        referencesPopover({
          anchor: box,
          environment: environmentOf(entry.win),
          result,
          unitLabel: () => "this script",
          reveal(ref, focus) {
            scriptInput.setSelection({ line: ref.line, col: ref.col });
            if (focus) scriptInput.focus();
          },
          onClose: () => scriptInput.focus(),
        });
      },
      rename: {
        unitLabel: () => "this script",
        apply(plan) {
          const mine = plan.units.find((u) => u.unit === SCRIPT_UNIT);
          if (mine) scriptInput.applyEdits(editorEdits(mine.edits), plan.label);
          return null;
        },
      },
      unitLabel: () => "this script",
      // The dialog's editor is not Slide's window's: its Code commands stay
      // in its own right-click menu and keys.
      windowCommands: false,
    });
    // F12 Go to Definition, Shift+F12 Find All References, F2 Rename Symbol,
    // Alt+F8 / Alt+Shift+F8 the next / previous problem; Ctrl+. code
    // actions, Shift+Alt+F Format Document, Ctrl+Shift+O / Ctrl+T Go to
    // Symbol (wren/language/keys.ts). No Ctrl+S here: OK keeps the script.
    scriptInput.onKeyStroke((key) => {
      if (key.kind === "down" && !key.composing && code.handleKey(key)) return { type: "consume" };
      if (key.kind === "down" && key.alt && !key.ctrl && !key.meta && key.key === "F8") {
        code.goToProblem(!key.shift);
        return { type: "consume" };
      }
      if (key.kind !== "down" || key.ctrl || key.alt || key.meta) return;
      if (key.key === "F12" && key.shift) code.findReferences();
      else if (key.key === "F12") code.goToDefinition();
      else if (key.key === "F2" && !key.shift) code.renameSymbol();
      else return;
      return { type: "consume" };
    });
    scriptRow.child(
      // A fixed box: a long line scrolls inside it instead of widening the
      // dialog (the editor's content width would otherwise size the sheet).
      new Box().w(440).h(160).border(fg(0.3)).clip().flexCol().child(scriptInput.grow().minW(0)),
    );
    // CodeEditor has no placeholder; the example sits under the field, and
    // the script's problems are counted beside it (no room for a list: the
    // squiggles and Alt+F8 show them).
    scriptRow.child(
      new Box()
        .flexRow()
        .mT(3)
        .gap(8)
        .w(440)
        .children([
          new Text('e.g. Slide.next()  ·  Slide.answer("Hello!")  ·  G["n"] = (G["n"] || 0) + 1')
            .size(12)
            .foreground(fg(0.55))
            .ellipsis()
            .minW(0)
            .grow(),
          new Text()
            .bindText(computed(() => problemsSummary(code.problems.get())))
            .bindVisible(computed(() => code.problems.get().length > 0))
            .size(12)
            .foreground(fg(0.75))
            .flexNone()
            .ariaLabel("Problems"),
        ]),
    );
    body.child(scriptRow);

    const syncRows = (): void => {
      const value = linkSelect.getValue();
      urlRow.setHidden(value !== "url");
      fileRow.setHidden(value !== "file");
      scriptRow.setHidden(value !== "script");
    };
    linkSelect.onChange(syncRows);
    syncRows();

    const dialog = customDialog({
      parent: entry.win,
      title: "Button",
      body,
      okLabel: "OK",
      cancelLabel: "Cancel",
    });
    acceptDialog = () => {
      dialog.accept();
    };
    const ok = await dialog.result();
    const snapshot = {
      label: labelInput.getValue(),
      linkKey: linkSelect.getValue(),
      url: urlInput.getValue(),
      path: fileInput.getValue(),
      script: scriptInput.getValue(),
    };
    if (requestedPick()) return { action: "pickFile", draft: snapshot };
    if (!ok) return { action: "cancel", draft: snapshot };
    return { action: "ok", draft: snapshot };
  }

  function disposeScriptSession(session: ScriptSession | null): void {
    const completion = session?.dispose();
    if (completion) retirement.own(completion);
  }

  function disposeScripts(): Promise<void> {
    if (scriptDisposal) return scriptDisposal;
    const failures: unknown[] = [];
    // Publish before view/geometry callbacks can re-enter. Only draining
    // waits for the next microtask; the stop actions below remain eager.
    const receipt = Promise.resolve().then(async () => {
      try {
        await retirement.settled();
      } catch (error) {
        if (!failures.includes(error)) failures.push(error);
      }
      scriptsRetiring = false;
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "Slide playback shutdown failed");
    });
    scriptDisposal = receipt;
    scriptsRetiring = true;
    scriptGeneration++;
    const sessions = [presentationScripts, playScripts];
    try {
      stopPresentation();
    } catch (error) {
      failures.push(error);
    }
    try {
      entry.playState?.stop();
    } catch (error) {
      failures.push(error);
    }
    // A synchronous UI failure cannot strand the native sessions it held.
    for (const session of sessions) {
      try {
        disposeScriptSession(session);
      } catch (error) {
        failures.push(error);
      }
    }
    return receipt;
  }

  function startPlay(): void {
    if (entry.playState || scriptsRetiring) return;
    // Finish text and paint while sync still updates the author tree. Once
    // playState is set, sync skips that tree, and a later card change would
    // dispose the editor onto the destination card.
    endTextEdit();
    endPainting();
    const frame = entry.win.frame();
    const oldSize = { width: frame.width, height: frame.height };
    const stack = entry.stack;
    const playState = {
      stop: (): void => {
        if (entry.playState !== playState) return;
        const currentScripts = playScripts;
        disposeScriptSession(currentScripts);
        playScripts = null;
        playScriptsPromise = null;
        entry.win.setGeometry({ width: oldSize.width, height: oldSize.height });
        entry.playState = null;
        sync();
      },
    };
    entry.playState = playState;
    // Swap to the play chrome BEFORE sizing: `sync()` hides the authoring
    // toolbars and shows the play bar synchronously, so the measurement below
    // sees the layout the card will actually live in. The window system then
    // measures everything between the frame edge and the stage — its own
    // titlebar and borders, and the play bar the app stacked above the stage —
    // so the card lands at exactly stack.width x stack.height.
    sync();
    if (!stack) throw new TypeError("Slide stack is not ready for playback");
    entry.win.sizeToContent(entry.view.stageHost, stack.width, stack.height);
    scriptDisposal = undefined;
    const generation = scriptGeneration;
    playScriptsPromise = import("./script.ts").then(({ createScriptSession }) => {
      const session = createScriptSession({
        go: (index: number) => {
          gotoCard(index, false);
        },
        parent: () => entry.win,
        count: stack.cards.length,
        current: () => stack.current,
      });
      if (entry.playState !== playState || generation !== scriptGeneration)
        disposeScriptSession(session);
      else playScripts = session;
      return session;
    });
    retirement.own(playScriptsPromise);
  }

  function startPresentation(): void {
    endTextEdit();
    if (presentationActive || scriptsRetiring || !entry.stack) return;
    const stack = entry.stack;
    presentationActive = true;
    applyAuthoringGate();
    host.startPresentation(mapSlideDocument(stack), stack.current);
    scriptDisposal = undefined;
    const generation = scriptGeneration;
    const starting = import("./script.ts").then(({ createScriptSession }) => {
      const session = createScriptSession({
        go: (index: number) => {
          gotoCard(index, false);
          host.navigatePresentation(index);
        },
        count: stack.cards.length,
        current: () => stack.current,
      });
      if (
        !presentationActive ||
        presentationScriptsPromise !== starting ||
        generation !== scriptGeneration
      )
        disposeScriptSession(session);
      else presentationScripts = session;
      return session;
    });
    presentationScriptsPromise = starting;
    retirement.own(starting);
  }

  // Paper is Slide's PDF: the print dialog's "Save as PDF" writes one.
  function print(): void {
    endTextEdit();
    endPainting();
    if (!entry.stack) return;
    const name = entry.path ? entry.path.slice(entry.path.lastIndexOf("/") + 1) : "";
    host.printCards(mapSlideDocument(entry.stack), name ? { title: name } : {});
  }

  function stopPresentation(): void {
    if (!presentationActive) return;
    presentationActive = false;
    applyAuthoringGate();
    disposeScriptSession(presentationScripts);
    presentationScripts = null;
    presentationScriptsPromise = null;
    host.stopPresentation();
  }

  const ready = (async () => {
    const record = !entry.isPeer && entry.id ? await readById(entry.id).catch(() => null) : null;
    entry.stack = parseStack(typeof record?.body === "string" ? record.body : "");
    loaded(record);
    entry.history = createHistory({
      snapshot: () => {
        const stack = entry.stack;
        if (!stack) throw new TypeError("Slide history has no stack to snapshot");
        return serializeStack(stack);
      },
      restore: (snapshot: string) => {
        // Drop the draft. Committing here would record a history step in the
        // middle of undo, and a bare clear after the swap lets dispose write
        // the draft onto the restored card. Leave the selection: the surface
        // drops keys that the restored card no longer has, and a move or
        // resize of an object that is still there should stay selected.
        abandonTextEdit();
        endPainting();
        entry.stack = parseStack(snapshot);
        sync();
      },
      equals: (a: string, b: string) => stripSlideNav(a) === stripSlideNav(b),
      max: UNDO_MAX,
      // Off while sharing (a whole-document restore would clobber peers) and
      // during Play and Present, where Undo must not rewrite the hidden deck.
      enabled: () =>
        authorEditable &&
        !entry.playState &&
        !presentationActive &&
        !entry.shareMod?.isSharing(entry),
    });
    entry.history.sync();
    // Undo and Redo: the author surface answers the standard commands while
    // it has the focus, and the document window's own history answers them
    // elsewhere. Both are this history, and the command goes to exactly one.
    const canEditHistory = () =>
      !!entry.stack && authorEditable && !entry.playState && !presentationActive;
    entry.history.subscribe(() => {
      editTick.set(++editVersion);
    });
    author.answerEditCommands(
      computed(() => {
        editTick.get();
        const history = entry.history;
        const operations: EditOperation[] = [];
        if (history && canEditHistory()) {
          if (history.canUndo()) operations.push("undo");
          if (history.canRedo()) operations.push("redo");
        }
        return operations;
      }),
      (operation) => {
        if (!canEditHistory()) return;
        if (operation === "undo") entry.history?.undo();
        else if (operation === "redo") entry.history?.redo();
      },
    );
    entry.goto = (index) => {
      gotoCard(index);
    };
    entry.endPaint = endPainting;
    // Commit onto the stack that is current when this runs. Collab calls it
    // from applyCollab, after the remote cards are installed.
    entry.endText = endTextEdit;
    entry.applyCollab = () => {
      return promiseFrom(() => {
        endTextEdit();
        endPainting();
        author.selection.set([]);
        sync();
      });
    };
    host
      .onPlayLink((link) => {
        const object = objectOf(entry, link.id, link.layer);
        if (!object?.link) return;
        const target = object.link;
        if (!entry.playState && !presentationActive) return;
        if (target.kind === "rel") {
          const stack = entry.stack;
          if (!stack) throw new TypeError("Slide navigation has no stack");
          const next = relTarget(target.dir, stack.current, stack.cards.length);
          gotoCard(next, false);
          if (presentationActive) host.navigatePresentation(next);
        } else if (target.kind === "card") {
          gotoCard(target.index, false);
          if (presentationActive) host.navigatePresentation(target.index);
        } else if (target.kind === "script") {
          const sessionPromise = entry.playState ? playScriptsPromise : presentationScriptsPromise;
          if (sessionPromise) {
            const running = sessionPromise.then((session) => {
              if (entry.playState || presentationActive) return session.run(target.src);
              return;
            });
            const owner = mountedEnvironmentOf(entry.win);
            if (owner) owner.retirement.own(running);
            else observeDetachedInsertion(running, "[slide] script handler failed:");
          }
        } else retirement.own(executeLink(entry.win, target));
      })
      .onPlayNavigation((navigation) => {
        gotoCard(navigation.card, false);
      })
      .onPlayStop(() => {
        if (presentationActive) stopPresentation();
        else entry.playState?.stop();
      });
    sync();
  })();

  return {
    ready,
    gotoCard,
    updateStatusLabel,
    scheduleSave,
    flushSave,
    endEditing() {
      endTextEdit();
      endPainting();
    },
    revert,
    newCard,
    newBackground,
    duplicateCard,
    deleteCard,
    prev: () => {
      gotoCard((entry.stack?.current ?? 0) - 1);
    },
    next: () => {
      gotoCard((entry.stack?.current ?? 0) + 1);
    },
    setTool,
    setAuthorEditable,
    toggleLayer,
    insertClipart,
    setPaintTool: (value) => {
      paintTool = value;
      sync();
    },
    setPaintColor: (value) => {
      paintColor = Color.parse(value) ?? paintColor;
      sync();
    },
    setPaintSize: (value) => {
      paintSize = Math.max(1, value);
      sync();
    },
    openJumpMenu,
    startPlay,
    startPresentation,
    stopPresentation,
    disposeScripts,
    print,
    applyCollab: () => {
      return promiseFrom(() => {
        endTextEdit();
        endPainting();
        author.selection.set([]);
        sync();
      });
    },
  };
}

function relTarget(direction: string, index: number, length: number): number {
  if (direction === "next") return Math.min(index + 1, length - 1);
  if (direction === "prev") return Math.max(index - 1, 0);
  if (direction === "first") return 0;
  if (direction === "last") return length - 1;
  return index;
}

async function imageDimensions(src: string): Promise<{ w: number; h: number }> {
  try {
    const image = await measureImage(src);
    const size = { w: image.width, h: image.height };
    return size.w > 0 && size.h > 0 ? size : { w: 200, h: 150 };
  } catch {
    return { w: 200, h: 150 };
  }
}
