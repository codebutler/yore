// TokenField widget — a bordered field that holds removable "token" pills (e.g.
// recipients) plus a trailing free-text input (widget-pixel-parity, Stage 3).
// v1 has NO dedicated token-field component; the look is the mail compose
// recipient row (js/apps/mail/compose.js) built from the css/base.css form
// aesthetic. The authentic v1 form (the pixel-parity target) is the gallery
// render at scripts/visual/widgets/v1-gallery/boot.js §"token-field":
//
//   • frame: a bordered field — display:flex; flex-wrap:wrap; align-items:center;
//            gap:4px; the field width; a 1px accent/0.4 border; the --bg-input
//            fill; 4px 6px padding; 30px min-height.
//   • token: each recipient pill — inline-flex; align-center; gap:3px; 1px 6px
//            padding; 13px text; accent/0.16 fill; 1px accent/0.4 border; fg/0.9.
//            A trailing px-close glyph at 11px, 0.6 opacity.
//   • input: a real <input type=text> — flex:1 1 60px; min-width:60px; NO border
//            / background / padding / outline (it blends into the frame); the
//            placeholder shows at base.css's ::placeholder fg/0.4.
//
// This widget re-creates that geometry EXACTLY in emotion (token-only colors,
// var(--cursor-*)) so its v2 shot pixel-matches v1's. The blocks resolve through
// ../recipes/token-field.ts so the frame/token/input styling stays in sync with
// the parity capture.
//
// API (mirrors the manifest sample { tokens, placeholder, width }):
//   TokenField({ tokens: ["alice@cb", "bob@cb"], placeholder: "Add recipient…" })
//   TokenField({ tokens, placeholder, width: 220 })
//   TokenField({ tokens, onRemove, onInput })
//
// `onRemove` fires with the token string (+ its index) when a pill's close glyph
// is clicked; `onInput` fires with the field's raw value on edit. Pure data
// builder, no DOM (lives under js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import { Input } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import {
  tokenFieldFrameRecipe,
  tokenFieldTokenRecipe,
  tokenFieldInputRecipe,
} from "../recipes/token-field.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

const ROOT_ATTR = "data-token-field";

export interface TokenFieldProps {
  // The token (pill) strings currently in the field.
  tokens?: string[];
  // Placeholder for the trailing free-text input.
  placeholder?: string;
  // Field width in px; default 220 (the sample).
  width?: number;
  // Fired with the token (+ its index) when a pill's close glyph is clicked.
  onRemove?: (token: string, index: number) => void;
  // Fired with the input's raw value on edit.
  onInput?: (value: string) => void;
  style?: StyleObject;
}

export function TokenField(props: TokenFieldProps): ElementSpec {
  const tokens = props.tokens ?? [];
  const placeholder = props.placeholder ?? "";
  const width = props.width ?? 220;

  // ── The pills + the trailing input ──────────────────────────────────────────
  const children: WidgetTree[] = tokens.map((t, i) => {
    // px-close glyph: currentColor (= the pill's fg/0.9) at 0.6 opacity,
    // matching v1's `opacity:0.6` close mask. The remove click lives on the
    // glyph (wrapped in a Box so it can carry onClick — Icon → Text takes none).
    const close = (
      <Icon name="close" size={11} color="currentColor" style={{ opacity: 0.6 }} />
    );
    return (
      <Box style={tokenFieldTokenRecipe()}>
        {t}
        {props.onRemove ? (
          <Box
            style={{ display: "inline-flex", cursor: "var(--cursor-pointer)" }}
            onClick={() => props.onRemove!(t, i)}
          >
            {close}
          </Box>
        ) : (
          close
        )}
      </Box>
    );
  });
  children.push(
    <Input
      type="text"
      placeholder={placeholder}
      style={tokenFieldInputRecipe()}
      onInput={props.onInput}
    />,
  );

  // ── The bordered frame (the mail compose recipient row) ──────────────────────
  const frame = (
    <Box style={{ ...tokenFieldFrameRecipe(), width: `${width}px` }}>{children}</Box>
  );

  // v1's gallery stage centers the field (flex center + 6px pad); the v2 cell
  // does NOT, so the root wrapper replicates that placement. The
  // [data-token-field] hook lives here (Box's builder only carries BOX_ATTRS,
  // so it's stamped after build — the Sidebar/Toolbar/Autocomplete idiom).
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
      {frame}
    </Box>
  );
  root.attrs = { ...(root.attrs ?? {}), [ROOT_ATTR]: "" };
  return root;
}
