// TextField widget — the v1 text-input chrome, two variants (spec §Widget
// catalog; manifest id "text-field").
//
// v1 source (the pixel-parity targets):
//   • default — origin/main css/base.css lines ~103-135: the global
//     `input[type=text|password|email|search|…]` + textarea chrome (VT323 14px,
//     letter-spacing 0.03em, color fg/0.9, --bg-input fill, 1px accent/0.4
//     border, 4px 6px padding, box-sizing border-box, ::placeholder fg/0.4,
//     :focus outline 1px accent/0.6 offset -1px, :disabled opacity .55 +
//     not-allowed). A bare <input>, as rendered by the Glyphs filter, Mail
//     subject, Viewer/Wire search inputs, etc. The Input PRIMITIVE already bakes
//     this exact chrome (recipes/form-control.ts), so the default variant is just
//     a styled Input — no extra wrapper.
//   • search — origin/main js/apps/filer/find.js:53-63 + js/apps/filer/style.css
//     :116-172 (the Filer "Find" bar): a leading px-search glyph, a borderless
//     free-text input that blends into the row's --bg-input fill, and a trailing
//     px-close clear button. The ROW is the bordered field. Mirrors the
//     glyphs/viewer/wire search bars too.
//
// All chrome is re-created in emotion (token-only colors rgb(var(--c-*)/α),
// var(--cursor-*)) via recipes/text-field.ts — NO css/base.css / icons.css
// adoption, NO .cb-*/px-* class hooks. Pure inert-spec data builder, no DOM
// (lives under js/lib/pc-ui/). Reference shape: js/lib/pc-ui/widgets/token-field.ts.
import { Box, Input } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import {
  textFieldRecipe,
  textFieldSearchInput,
  textFieldClearButton,
  textFieldSearchGlyphColor,
} from "../recipes/text-field.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

export type TextFieldVariant = "default" | "search";

export interface TextFieldProps {
  variant?: TextFieldVariant;
  // The field's current value.
  value?: string;
  placeholder?: string;
  type?: "text" | "password" | "email" | "url" | "tel" | "search" | "number";
  // Field width in px (matches the manifest sample's `width`). When omitted the
  // field sizes to its container / intrinsic width.
  width?: number;
  disabled?: boolean;
  readOnly?: boolean;
  autofocus?: boolean;
  // search variant glyphs (px- names; default px-search leading + px-close clear).
  searchGlyph?: string;
  clearGlyph?: string;
  // Fired with the raw value on edit (onInput) / commit (onChange).
  onInput?: (value: string) => void;
  onChange?: (value: string) => void;
  // Fired when the search variant's clear button is clicked.
  onClear?: () => void;
  style?: StyleObject;
  class?: string;
}

export function TextField(props: TextFieldProps = {}): ElementSpec {
  const variant: TextFieldVariant = props.variant ?? "default";
  const widthStyle: StyleObject = props.width != null ? { width: `${props.width}px` } : {};

  // ── default ─────────────────────────────────────────────────────────────────
  // A bare Input — the form-control chrome (border/bg/padding/font/placeholder/
  // focus/disabled) comes from the Input primitive's baked formControlStyle, so
  // we only layer width + the caller's style on top.
  if (variant !== "search") {
    return (
      <Input
        type={props.type ?? "text"}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        readOnly={props.readOnly}
        autofocus={props.autofocus}
        onInput={props.onInput}
        onChange={props.onChange}
        class={props.class}
        style={{ ...widthStyle, ...props.style }}
      />
    );
  }

  // ── search ──────────────────────────────────────────────────────────────────
  // The bordered row (the Filer find-bar frame): leading glyph + borderless input
  // + trailing clear button.
  const glyph = (
    <Icon name={props.searchGlyph ?? "search"} size={14} color={textFieldSearchGlyphColor} />
  );

  const input = (
    <Input
      type="search"
      value={props.value}
      placeholder={props.placeholder}
      disabled={props.disabled}
      readOnly={props.readOnly}
      autofocus={props.autofocus}
      onInput={props.onInput}
      onChange={props.onChange}
      // The borderless in-frame input look (overrides the primitive's baked chrome).
      style={textFieldSearchInput}
    />
  );

  // The clear button — a borderless px-close glyph button (matches the Filer
  // find-bar close). Box carries the onClick (Icon → Text takes none); the glyph
  // follows currentColor so the button's hover-brighten reaches it.
  // Capture onClear into a const so TypeScript narrows to non-optional inside
  // the arrow closure (props is mutable — TS can't track props.onClear across
  // the closure boundary without a local binding).
  const onClear = props.onClear;
  const clear = (
    <Box
      role="button"
      tabIndex={0}
      style={textFieldClearButton}
      onClick={onClear ? () => onClear() : undefined}
    >
      <Icon name={props.clearGlyph ?? "close"} size={13} color="currentColor" />
    </Box>
  );

  return (
    <Box
      class={props.class}
      style={{
        ...textFieldRecipe({ variant: "search" }),
        ...widthStyle,
        ...props.style,
      }}
    >
      {[glyph, input, clear]}
    </Box>
  );
}
