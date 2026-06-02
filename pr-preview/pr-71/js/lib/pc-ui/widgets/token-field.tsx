// TokenField widget — a flex-wrap row of removable "token" pills above an
// "+ Add …" affordance line (widget-pixel-parity, Stage 3). The pixel-parity
// target is the Calendar event-editor attendee picker (js/apps/calendar/
// editor.js renderChips() + style.css .cal-editor-attendee-chip), exactly as the
// v1 gallery renders it (scripts/visual/widgets/v1-gallery/boot.js §"token-field"):
//
//   • frame: a bare column box — flex column; 4px gap; the field width. NO
//            border / fill / min-height (v1's outer box is unstyled).
//   • chips: a flex-wrap row — gap 4px — of the pills.
//   • token: each attendee pill — inline-flex; align-center; gap 4px; padding
//            1px 4px 1px 8px; 12px text; accent/0.18 fill; 1px accent/0.3
//            border; border-radius 10px. A trailing remove button (transparent,
//            borderless, 11px, padding 0 2px) carries a cancel glyph (px-cancel)
//            at 1em (= 11px), full currentColor.
//   • add:   the "+ Add invitee" line below — 13px; accent/0.9 color; pointer
//            cursor (v1's picker <summary>, rendered as a plain text line).
//
// This widget re-creates that geometry EXACTLY in emotion (token-only colors,
// var(--cursor-*)) so its v2 shot pixel-matches v1's. The blocks resolve through
// ../recipes/token-field.ts so the frame/chips/token/add styling stays in sync
// with the parity capture. The gallery Cell already centers a natural-sized
// widget (flex center + 6px pad, mirroring v1's `.wstage`), so this widget emits
// ONLY the v1 column box — no extra centering wrapper.
//
// API (mirrors the manifest sample { tokens, placeholder, width }):
//   TokenField({ tokens: ["Alice", "bob@cb…"], placeholder: "+ Add invitee" })
//   TokenField({ tokens, placeholder, width: 220 })
//   TokenField({ tokens, onRemove, onAdd })
//
// `onRemove` fires with the token string (+ its index) when a pill's remove
// glyph is clicked; `onAdd` fires when the add line is clicked. Pure data
// builder, no DOM (lives under js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import {
  tokenFieldFrameRecipe,
  tokenFieldChipsRecipe,
  tokenFieldTokenRecipe,
  tokenFieldRemoveRecipe,
  tokenFieldAddRecipe,
} from "../recipes/token-field.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

const ROOT_ATTR = "data-token-field";

export interface TokenFieldProps {
  // The token (pill) strings currently in the field.
  tokens?: string[];
  // Label for the trailing "+ Add …" affordance line.
  placeholder?: string;
  // Field (column) width in px; default 220 (the sample).
  width?: number;
  // Fired with the token (+ its index) when a pill's remove glyph is clicked.
  onRemove?: (token: string, index: number) => void;
  // Fired when the "+ Add …" affordance line is clicked.
  onAdd?: () => void;
  style?: StyleObject;
}

export function TokenField(props: TokenFieldProps): ElementSpec {
  const tokens = props.tokens ?? [];
  const placeholder = props.placeholder ?? "";
  const width = props.width ?? 220;

  // ── The pills ────────────────────────────────────────────────────────────────
  // Capture onRemove in a const so the per-token closure closes over the
  // narrowed non-optional reference rather than the optional props field
  // (control flow does not narrow through the closure boundary).
  const onRemove = props.onRemove;
  const chipNodes: WidgetTree[] = tokens.map((t, i) => {
    // cancel glyph (px-cancel): currentColor at 1em (= the button's 11px),
    // full opacity — matching v1's `.px-icon` default inside the remove button.
    const remove = (
      <Box
        style={tokenFieldRemoveRecipe()}
        onClick={onRemove ? () => onRemove(t, i) : undefined}
      >
        <Icon name="cancel" size={11} title="Remove" />
      </Box>
    );
    return (
      <Box style={tokenFieldTokenRecipe()}>
        {t}
        {remove}
      </Box>
    );
  });

  // ── The bare column box: chips row + "+ Add …" line ──────────────────────────
  const root: ElementSpec = (
    <Box style={{ ...tokenFieldFrameRecipe(), width: `${width}px`, ...props.style }}>
      <Box style={tokenFieldChipsRecipe()}>{chipNodes}</Box>
      <Box style={tokenFieldAddRecipe()} onClick={props.onAdd}>
        {placeholder}
      </Box>
    </Box>
  );
  // [data-token-field] hook (Box's builder only carries BOX_ATTRS, so it's
  // stamped after build — the Sidebar/Toolbar/Autocomplete idiom).
  root.attrs = { ...root.attrs, [ROOT_ATTR]: "" };
  return root;
}
