// Sheet image policy.
//
// Sheet files keep clipart and FancyText in their historical, application
// shaped records. The renderer deliberately does not know about
// those formats, so this module is the small seam that closes records into
// renderer values and owns the two insertion/edit picker flows.  It contains
// no surface or host state: callers decide how a returned record is persisted
// and when the renderer receives the mapped value.

import type { DialogParent } from "../../../sdk/system/dialog.ts";
import type { SheetImage as RendererSheetImage, SheetPosition } from "../../../sdk/gui/toolkit.ts";
import type { SheetAnchor, SheetImage as PersistedSheetImage } from "./sheet-model.ts";

export type { SheetImage } from "./sheet-model.ts";
export type { PersistedSheetImage };

export const DEFAULT_IMAGE_W = 120;
export const DEFAULT_IMAGE_H = 90;
export const DEFAULT_FANCY_TEXT_W = 240;
export const DEFAULT_FANCY_TEXT_H = 70;
export const IMAGE_ANCHOR_OFFSET = 4;

/** Result shape returned by `sdk/lib/clipart.ts`'s picker. */
export interface ClipartPickerResult {
  readonly dataUrl: string;
  readonly title: string;
  readonly id: string;
}

/** Result shape returned by `sdk/lib/fancytext.ts`'s picker. */
export interface FancyTextPickerResult {
  readonly text: string;
  readonly styleId: number;
}

export interface FancyTextValue {
  readonly text: string;
  readonly styleId: number;
}

interface FancyTextModule {
  renderFancyTextMarkup(text: string, styleId: unknown): string | null;
  openFancyTextPicker(
    opts?: {
      initialText?: string;
      initialStyle?: unknown;
    },
    parent?: DialogParent,
  ): Promise<FancyTextPickerResult | null>;
}

let nextId = Math.floor(Math.random() * 1e6);

function newImageId(): string {
  return "img_" + (++nextId).toString(36);
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function nonEmptyString(value: unknown, fallback: string): string {
  const result = stringValue(value);
  return result || fallback;
}

export function isAllowedClipartSource(source: string): boolean {
  return /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(source);
}

function position(anchor: SheetAnchor): SheetPosition {
  return {
    col: anchor.col,
    row: anchor.row,
    ...(anchor.dx === undefined ? {} : { dx: anchor.dx }),
    ...(anchor.dy === undefined ? {} : { dy: anchor.dy }),
  };
}

function imageAnchor(active: SheetPosition): SheetAnchor {
  return {
    col: active.col,
    row: active.row,
    dx: IMAGE_ANCHOR_OFFSET,
    dy: IMAGE_ANCHOR_OFFSET,
  };
}

function asFancyTextValue(value: FancyTextValue): FancyTextValue {
  return { text: value.text, styleId: value.styleId };
}

// These imports stay lazy because the picker modules are UI modules.  In
// particular, mapping an existing clipart-only document remains a clean,
// browser-free operation until a FancyText record actually needs rendering.
let fancyTextMod: FancyTextModule | null = null;
let fancyTextLoading: Promise<FancyTextModule> | null = null;

async function ensureFancyText(): Promise<FancyTextModule> {
  if (fancyTextMod) return fancyTextMod;
  fancyTextLoading ??= import("../../../sdk/lib/fancytext.ts").then(
    (module) => (fancyTextMod = module as unknown as FancyTextModule),
  );
  return fancyTextLoading;
}

/**
 * Close one persisted record for the renderer.
 *
 * Unknown record kinds, missing clipart sources, and unknown FancyText styles
 * return `null`; malformed records therefore cannot leak an application
 * shaped value into the renderer contract.
 */
export async function mapSheetImage(
  record: PersistedSheetImage,
): Promise<RendererSheetImage | null> {
  const common = {
    id: record.id,
    anchor: position(record.anchor),
    w: record.w,
    h: record.h,
  };

  if (record.kind === "clipart") {
    const src = stringValue(record.src);
    if (!isAllowedClipartSource(src)) return null;
    return {
      ...common,
      kind: "image",
      src,
      alt: nonEmptyString(record.title, "Clipart"),
    };
  }

  if (record.kind === "fancytext") {
    const module = await ensureFancyText();
    const markup = module.renderFancyTextMarkup(stringValue(record.text), record.styleId);
    if (!markup) return null;
    return { ...common, kind: "markup", markup };
  }

  return null;
}

/** Close all supported persisted records, preserving their stored order. */
export async function mapSheetImages(
  records: readonly PersistedSheetImage[],
): Promise<RendererSheetImage[]> {
  const mapped = await Promise.all(records.map((record) => mapSheetImage(record)));
  return mapped.filter((image): image is RendererSheetImage => image !== null);
}

/** Pure constructor for a persisted clipart record. */
export function createClipartRecord(
  active: SheetPosition,
  result: ClipartPickerResult,
): PersistedSheetImage {
  return {
    id: newImageId(),
    kind: "clipart",
    anchor: imageAnchor(active),
    w: DEFAULT_IMAGE_W,
    h: DEFAULT_IMAGE_H,
    src: result.dataUrl,
    title: result.title,
    clipartId: result.id,
  };
}

/** Pure constructor for a persisted FancyText record. */
export function createFancyTextRecord(
  active: SheetPosition,
  value: FancyTextValue,
): PersistedSheetImage {
  return {
    id: newImageId(),
    kind: "fancytext",
    anchor: imageAnchor(active),
    w: DEFAULT_FANCY_TEXT_W,
    h: DEFAULT_FANCY_TEXT_H,
    text: value.text,
    styleId: value.styleId,
  };
}

/** Open the clipart picker and return a new record at the active cell. */
export async function insertClipart(
  active: () => SheetPosition,
  parent: DialogParent = null,
): Promise<PersistedSheetImage | null> {
  const { openClipartPicker } = await import("../../../sdk/lib/clipart.ts");
  const result = (await openClipartPicker(parent)) as ClipartPickerResult | null;
  return result ? createClipartRecord(active(), result) : null;
}

/** Open the FancyText picker and return a new record at the active cell. */
export async function insertFancyText(
  active: () => SheetPosition,
  parent: DialogParent = null,
): Promise<PersistedSheetImage | null> {
  const module = await ensureFancyText();
  const result = await module.openFancyTextPicker({ initialText: "", initialStyle: null }, parent);
  return result ? createFancyTextRecord(active(), asFancyTextValue(result)) : null;
}

/**
 * Apply a FancyText value to one record without opening a picker.
 *
 * The returned record is a copy, allowing a caller to replace it in its
 * document immutably.  Non-FancyText records and mismatched IDs are rejected.
 */
export function updateFancyTextRecord(
  record: PersistedSheetImage,
  imageId: string,
  value: FancyTextValue,
): PersistedSheetImage | null {
  if (record.id !== imageId || record.kind !== "fancytext") return null;
  return { ...record, text: value.text, styleId: value.styleId };
}

/** Replace one FancyText record by ID, leaving the input array untouched. */
export function updateFancyTextById(
  records: readonly PersistedSheetImage[],
  imageId: string,
  value: FancyTextValue,
): PersistedSheetImage[] {
  return records.map((record) => updateFancyTextRecord(record, imageId, value) ?? record);
}

/** Open the editor for an existing FancyText record and return its replacement. */
export async function editFancyTextRecord(
  record: PersistedSheetImage,
  parent: DialogParent = null,
): Promise<PersistedSheetImage | null> {
  if (record.kind !== "fancytext") return null;
  const module = await ensureFancyText();
  const result = await module.openFancyTextPicker(
    {
      initialText: stringValue(record.text),
      initialStyle: record.styleId ?? null,
    },
    parent,
  );
  return result ? updateFancyTextRecord(record, record.id, asFancyTextValue(result)) : null;
}

/**
 * Open the editor for the FancyText record identified by `imageId`.
 * A new array is returned only when a record exists and the picker accepts;
 * cancellation and a non-FancyText ID return `null`.
 */
export async function editFancyTextById(
  records: readonly PersistedSheetImage[],
  imageId: string,
  parent: DialogParent = null,
): Promise<PersistedSheetImage[] | null> {
  const record = records.find((candidate) => candidate.id === imageId);
  if (!record || record.kind !== "fancytext") return null;
  const edited = await editFancyTextRecord(record, parent);
  return edited
    ? records.map((candidate) => (candidate.id === imageId ? edited : candidate))
    : null;
}
