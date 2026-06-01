// Autocomplete widget — a text field with a popover-anchored, filtered option
// list (widget-pixel-parity, Stage 3). v1 has NO dedicated autocomplete
// component; the look is css/base.css's input chrome + the generic menu surface
// (css/cb-menu.css `.cb-context-menu` / `.cb-context-menu-item`) used as the
// dropdown. The authentic v1 form (the pixel-parity target) is the gallery
// render at scripts/visual/widgets/v1-gallery/boot.js §"autocomplete":
//
//   • outer: position:relative, display:inline-block, NO padding — the layout
//     box is JUST the input (the dropdown is absolutely positioned and so does
//     not contribute height). The gallery cell's stage centers it (flex center
//     + 6px pad), so the widget root carries that same centering wrapper.
//   • field   : a real <input type=text> (base.css input[type=text] chrome),
//                width = `width` (180 in the sample), value = the query.
//   • dropdown: `.cb-context-menu.open` anchored left:0 / top:30px, min-width =
//                `width`, the bg-window surface + 1px accent/0.55 border + the
//                2px 2px 0 accent/0.2 hard shadow.
//   • items   : `.cb-context-menu-item` rows (6px 10px pad, fg/0.85); the
//                highlighted row (.is-highlighted) gets the accent/0.32 fill +
//                a 1px accent/0.7 inset outline.
//
// This widget re-creates that geometry EXACTLY in emotion (token-only colors,
// var(--cursor-*)), so its v2 shot pixel-matches v1's. The blocks resolve
// through ../recipes/autocomplete.ts so the field/menu/item styling stays in
// sync with the parity capture.
//
// API (mirrors the manifest sample { value, open, options, highlightedIndex,
// width }):
//   Autocomplete({ value: "ali", options: ["alice", "alicia", "alistair"] })
//   Autocomplete({ value: "ali", options, highlightedIndex: 0, open: true })
//   Autocomplete({ value: "ali", open: false })            // field only
//   Autocomplete({ value, options, onInput, onSelect })
//
// `onInput` fires with the field's raw value on edit; `onSelect` fires with the
// option string (+ its index) when a row is clicked. Pure data builder, no DOM
// (lives under js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import { Input } from "../primitives.ts";
import {
  autocompleteFieldRecipe,
  autocompleteMenuRecipe,
  autocompleteItemRecipe,
} from "../recipes/autocomplete.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

const ROOT_ATTR = "data-autocomplete";

export interface AutocompleteProps {
  // The current query text (drives the field value).
  value: string;
  // The filtered option strings shown in the dropdown.
  options?: string[];
  // Whether the dropdown is open (default true when options are supplied).
  open?: boolean;
  // Index of the highlighted option row (default 0); -1 for none.
  highlightedIndex?: number;
  // Field width in px (also the dropdown's min-width); default 180 (the sample).
  width?: number;
  // Fired with the field's raw value on edit.
  onInput?: (value: string) => void;
  // Fired with the chosen option (+ its index) when a row is clicked.
  onSelect?: (value: string, index: number) => void;
  style?: StyleObject;
}

export function Autocomplete(props: AutocompleteProps): ElementSpec {
  const value = props.value;
  const options = props.options ?? [];
  const open = props.open ?? options.length > 0;
  const highlightedIndex = props.highlightedIndex ?? 0;
  const width = props.width ?? 180;

  // ── The text field (base.css input chrome) ──────────────────────────────────
  const field = (
    <Input
      type="text"
      value={value}
      style={{ ...autocompleteFieldRecipe(), width: `${width}px` }}
      onInput={props.onInput}
    />
  );

  // ── The popover-anchored option list (.cb-context-menu) ──────────────────────
  const boxChildren: WidgetTree[] = [field];
  if (open && options.length) {
    const items: WidgetTree[] = options.map((opt, i) => {
      const variant = i === highlightedIndex ? "highlighted" : "default";
      return (
        <Box
          style={autocompleteItemRecipe({ variant })}
          onClick={props.onSelect ? () => props.onSelect!(opt, i) : undefined}
        >
          {opt}
        </Box>
      );
    });
    // v1 anchors the menu with `min-width: <width>`; since its content is
    // narrower than the field, it resolves to exactly the field width (the
    // border-box 1px frame included), flush with the input's right edge.
    const menu = (
      <Box style={{ ...autocompleteMenuRecipe(), width: `${width}px` }}>
        {items}
      </Box>
    );
    boxChildren.push(menu);
  }

  // The positioned box (relative, inline-block, NO padding): its layout box is
  // JUST the field, so it centers in the stage at the field's height — the
  // absolute dropdown overflows below exactly as v1's does.
  const box = (
    <Box style={{ position: "relative", display: "inline-block" }}>
      {boxChildren}
    </Box>
  );

  // v1's gallery stage centers the autocomplete (flex center + 6px pad); the v2
  // cell does NOT, so the root wrapper replicates that placement. The
  // [data-autocomplete] hook lives here (Box's builder only carries BOX_ATTRS,
  // so it's stamped after build — the Sidebar/Toolbar/ColorPicker idiom).
  const root: ElementSpec = (
    <Box
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "6px",
        boxSizing: "border-box",
        ...(props.style ?? {}),
      }}
    >
      {box}
    </Box>
  );
  root.attrs = { ...(root.attrs ?? {}), [ROOT_ATTR]: "" };
  return root;
}
