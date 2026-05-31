// Shared styled() widgets for buddies views. Builds on top of pc-ui
// primitives + widgets with baked-in style objects for shapes that
// recur across multiple view files (toolbar tool buttons, form-field
// rows, dialog buttons, action buttons, etc.). When a shape only
// shows up in one view, leave it inline at the call site.
//
// Naming: each helper drops the chat-app-specific prefix and uses
// the role-shaped name (Tool, TalkButton, Field, FieldCaption, …)
// — the call-site shape is the same as the underlying widget, just
// with the inlined style.
//
// All token vars (rgb(var(--c-fg) / α), rgb(var(--c-accent) / α),
// var(--bg-button), var(--bg-window), var(--cursor-pointer)) carry
// the global theme through; no hardcoded hex.

import { Box, Label, Button, TextField, TextArea, styled } from "pc-ui";

// ── Shared building blocks ──────────────────────────────────────────

// Form-field row: stacked column with small uppercase caption.
// Replaces .cb-talk-field. Children: the caption + the input.
// The :host(:not([mobile])) .cb-talk-signon-form .cb-talk-field rule
// (font-size: 14px on signon-form desktop) is now applied at the
// signon call-site (style override on the Field instance).
export const Field = styled(Box, {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  fontFamily: "'VT323', monospace",
  fontSize: 12,
  letterSpacing: "0.05em",
  textTransform: "uppercase",
  color: "rgb(var(--c-fg) / 0.55)",
  "& input, & select, & textarea": {
    width: "100%",
    textTransform: "none",
    letterSpacing: 0,
  },
});

// Inline checkbox row — flex row with the checkbox + a string label.
// Replaces .cb-talk-checkbox.
export const CheckboxRow = styled(Box, {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  fontFamily: "'VT323', monospace",
  fontSize: 13,
  color: "rgb(var(--c-fg) / 0.7)",
  cursor: "var(--cursor-pointer)",
  "& input": { width: "auto" },
});

// ── Toolbar tool button ─────────────────────────────────────────────

// Formatting toolbar tool buttons (Bold, Italic, Underline, color
// wrapper, smiley btn). The `active` state is reflected via the
// state="active" prop on Button (which maps to .is-active class
// from the renderer's writeStyleProp). For Box-typed tool slots
// (the color-picker wrapper) toggle via &[data-active="true"] —
// included below so a Tool-Box with data-active="true" gets the
// same accent treatment.
//
// `:host([mobile])` size-up rules used to scope the tool inside
// .cb-talk-im-toolbar/.cb-talk-room-toolbar/.cb-talk-room-head;
// covered here by `@media (max-width: 768px)` since pc-ui can't
// observe the host attribute from inside emotion. This is good
// enough — `isMobile()` from js/mobile.js is also viewport-driven.
export const Tool = styled(Button, {
  fontFamily: "'VT323', monospace",
  fontSize: 13,
  padding: "2px 8px",
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.8)",
  cursor: "var(--cursor-pointer)",
  lineHeight: "16px",
  minWidth: 22,
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  "&.is-active, &.active": {
    background: "rgb(var(--c-accent) / 0.22)",
    color: "rgb(var(--c-fg) / 1)",
  },
  "@media (max-width: 768px)": {
    fontSize: 15,
    padding: "6px 10px",
    minWidth: 36,
    minHeight: 36,
    "& .px-icon": { width: 18, height: 18 },
  },
});

// Tool used as a Box wrapper around an inline child (color picker,
// etc.) — same look as Tool but no Button semantics. Padding is
// reset to 0 so the inner <input> drives the bounds.
export const ToolBox = styled(Box, {
  display: "inline-flex",
  alignItems: "center",
  padding: 0,
  fontFamily: "'VT323', monospace",
  fontSize: 13,
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.8)",
  cursor: "var(--cursor-pointer)",
  lineHeight: "16px",
  minWidth: 22,
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  "& input": {
    border: 0,
    padding: 0,
    height: 20,
    width: 24,
    cursor: "var(--cursor-pointer)",
    background: "transparent",
  },
  "@media (max-width: 768px)": {
    minWidth: 36,
    minHeight: 36,
    "& input": { height: 28, width: 32 },
  },
});

// ── Action button (vertical icon+label stack) ───────────────────────

// Used in the buddy-list footer and the IM action bar. The
// icon-only buddy-list variant is squared via a per-call style
// override at the call site (width/height/padding 0).
export const ActionBtn = styled(Button, {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 2,
  fontFamily: "'VT323', monospace",
  fontSize: 11,
  letterSpacing: "0.05em",
  padding: "4px 8px 2px",
  border: "1px solid transparent",
  background: "transparent",
  color: "rgb(var(--c-fg) / 0.75)",
  cursor: "var(--cursor-pointer)",
  minWidth: 54,
  lineHeight: 1,
  "& svg": { display: "block" },
  "&:hover": {
    background: "rgb(var(--c-accent) / 0.08)",
    borderColor: "rgb(var(--c-accent) / 0.25)",
    color: "rgb(var(--c-fg) / 1)",
  },
  "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
});

export const ActionBtnPrimary = styled(ActionBtn, {
  color: "rgb(var(--c-accent) / 1)",
  "&:hover": {
    background: "rgb(var(--c-accent) / 0.12)",
    borderColor: "rgb(var(--c-accent) / 0.4)",
  },
});

// Icon-only square variant for the buddy-list footer row. Same look
// as ActionBtn but no labels under the icon, fixed 32×32.
export const ActionBtnIconOnly = styled(ActionBtn, {
  width: 32,
  height: 32,
  minWidth: 0,
  padding: 0,
  justifyContent: "center",
  "@media (max-width: 768px)": {
    flex: 1,
    width: "auto",
    height: 48,
    minWidth: 0,
    "& .px-icon": { width: 24, height: 24 },
  },
});

// ── Dialog title and dialog button ──────────────────────────────────

// Title at the top of a dialog (Join Chat, Preferences, Invite,
// Away). Padding-bottom + bottom border separate it from the form.
export const DialogTitle = styled(Label, {
  fontFamily: "'VT323', monospace",
  fontSize: 16,
  letterSpacing: "0.05em",
  color: "rgb(var(--c-fg) / 0.95)",
  paddingBottom: 6,
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
});

// Generic chat-style button. Sits inside a `.cb-actions`-style row;
// each dialog supplies its own variant (Cancel/Save/Go etc.) but
// the base look is identical.
export const TalkButton = styled(Button, {
  // No own paint — uses the Button widget's recipe (which already
  // matches base.css's default button look). Kept as a styled() so
  // call sites can drop `className: "cb-talk-button …"`.
});

// ── Dialog body container ───────────────────────────────────────────

// Common dialog body: stacked column, fixed 300px wide, 12/14px
// padding, 10px gap. Used by Join Chat, Invite, Prefs, Get Info.
export const DialogBody = styled(Box, {
  width: 300,
  padding: "12px 14px 14px",
  display: "flex",
  flexDirection: "column",
  gap: 10,
});

// Generic text input + textarea used inside dialog forms. The
// existing `cb-talk-input` class was layered on top of the base.css
// input styling; no extra paint rules were defined for it, so this
// is a no-op styled() that lets call sites drop the className.
export const TalkInput = styled(TextField, {});
export const TalkTextArea = styled(TextArea, {});
