// FancyText picker and semantic renderer entry points shared by document apps.
// Artwork is serialized by a renderer-neutral scene writer.

import { type DialogParent } from "../system/dialog.ts";
import { requiredItem } from "../std/array.ts";
import { customDialog } from "../system/dialog.ts";
import { Box, Button, Input, Image, Text } from "../gui/toolkit.ts";
import { FANCY_TEXT_STYLES, renderFancyText, type FancyTextStyle } from "./internal/fancy-text.ts";

export { FANCY_TEXT_STYLES };

const DEFAULT_TEXT = "FancyText";

/** Return self-contained serialized markup for a supported style. */
export function renderFancyTextMarkup(text: string, styleId: number | string): string | null {
  return renderFancyText(text, styleId)?.markup ?? null;
}

interface FancyTextPickerOptions {
  readonly initialText?: string;
  readonly initialStyle?: number | string | null;
}

// `parent` is the document window the insert was requested from, so the picker
// opens as a sheet on it; omit it for the centered screen modal.
export async function openFancyTextPicker(
  { initialText = "", initialStyle = null }: FancyTextPickerOptions = {},
  parent: DialogParent = null,
): Promise<{ text: string; styleId: number } | null> {
  const wrap = new Box().controlId("ft-picker").flexCol().gap(8).w(406);
  const label = new Text("Your Text").style("inline").controlId("ft-label");
  const input = new Input()
    .controlId("ft-text")
    .value(initialText || "")
    .placeholder(DEFAULT_TEXT)
    .flat()
    .inlineBlock()
    .w(139)
    .h(24);
  const grid = new Box()
    .controlId("ft-grid")
    .flow("grid")
    .gridColumns(3)
    .gap(6)
    .maxH(360)
    .scrollY();
  wrap.children([new Box().flexRow().gap(8).children([label, input]), grid]);

  let selectedId = Number(initialStyle) || requiredItem(FANCY_TEXT_STYLES, 0).id;
  let acceptDialog = () => {};
  const tiles = new Map<number, Button>();

  function buildTile(style: FancyTextStyle): void {
    const rendered = renderFancyText(input.getValue(), style.id);
    if (!rendered) return;
    const canvas = new Image(`data:image/svg+xml,${encodeURIComponent(rendered.markup)}`)
      .flexNone()
      .w(112)
      .h(72)
      .fit("contain");
    const tile = new Button()
      .controlId(`ft-tile-${String(style.id)}`)
      .tooltip(style.name)
      .minW(0)
      .lineAlign("top");
    tile.child(canvas);
    tile.onClick(() => {
      selectTile(style.id);
    });
    tile.onDoubleClick(() => {
      selectTile(style.id);
      acceptDialog();
    });
    grid.child(tile);
    tiles.set(style.id, tile);
  }

  function selectTile(id: number): void {
    selectedId = id;
    for (const [key, tile] of tiles) tile.pressed(key === id);
  }

  for (const style of FANCY_TEXT_STYLES) buildTile(style);
  selectTile(selectedId);

  input.onInput((value) => {
    for (const style of FANCY_TEXT_STYLES) {
      const tile = tiles.get(style.id);
      const canvas = tile?.childNodes[0];
      if (!(canvas instanceof Image)) continue;
      const rendered = renderFancyText(value, style.id);
      if (rendered) canvas.source(`data:image/svg+xml,${encodeURIComponent(rendered.markup)}`);
    }
  });

  const dialog = customDialog({ parent, title: "Insert FancyText", body: wrap });
  acceptDialog = () => {
    dialog.accept();
  };
  const ok = await dialog.result();
  if (!ok) return null;
  return { text: input.getValue() || DEFAULT_TEXT, styleId: selectedId };
}
