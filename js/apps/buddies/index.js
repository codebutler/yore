// Buzz chat app. Registry entry point: exports a create() factory that
// returns the lifecycle handles for the app-registry contract, plus
// wires the sign-on flow → buddy list → IM / chat-room windows, and
// routes incoming network actions to the right view modules.
//
// Real pc-ui port: every cb-window-mounting view (signon, buddy-list,
// im-window, chat-room, join-chat, prefs, away, invite, getinfo) now
// builds its body declaratively via the pc-ui widget catalog
// (Container/Span/Button/TextField/TextArea/Select/etc.) — see the
// per-view files. This index.js stays imperative because it
// doesn't mount windows itself; it's the orchestrator that wires the
// network actions, presence subscriptions, sign-on/off lifecycle, the
// tray icon, and the screensaver bridge.
//
// All per-process state lives in the create() closure (no module-level
// `let` state). The view modules expose imperative setOnX() / setCallbacks
// hooks for orchestrator → view handoff; create() wires those once per
// instance.

import { injectGlobalCss } from "../../lib/pc-ui-dom/inject-global.js";

// Per-window content styles, adopted into each window's shadow root by
// mountWindow (manifest `styles`) — every buddies window is isolated. The
// view modules import the exported `styleSheet` so all windows share one
// sheet. Inlined from the former js/apps/buddies/style.css; the file was
// deleted in the Phase 2 sweep.
const BUDDIES_BODY_CSS = `
/* Chat app styles — follow the site's schematic/VT323 design language.
 * Form controls and buttons inherit from base.css globals; this section
 * only adds chat-specific layout. Everything keys off --c-accent /
 * --c-fg / --bg-window / --bg-button so dark mode flips automatically.
 */

/* ── shared building blocks ──────────────────────────────────────────── */
.cb-talk-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-family: 'VT323', monospace;
  font-size: 12px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: rgb(var(--c-fg) / 0.55);
}
.cb-talk-field input,
.cb-talk-field select,
.cb-talk-field textarea {
  width: 100%;
  text-transform: none;
  letter-spacing: 0;
}
.cb-talk-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: 'VT323', monospace;
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.7);
  cursor: var(--cursor-pointer);
}
.cb-talk-checkbox input { width: auto; }
.cb-talk-link {
  color: rgb(var(--c-accent) / 0.9);
  text-decoration: underline;
  text-decoration-style: dotted;
  text-decoration-thickness: 1px;
  text-underline-offset: 3px;
  cursor: var(--cursor-pointer);
  font-family: 'VT323', monospace;
  font-size: 12px;
}
.cb-talk-identicon { image-rendering: pixelated; }

/* ── sign-on ─────────────────────────────────────────────────────────── */
/* Base layout is fully responsive — fills its container as a hero card.
   On mobile the maximized window stretches it edge-to-edge naturally.
   Desktop adds width/height bounds further down to lock it back to the
   compact AIM-style 220px card. */
.cb-talk-signon {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
}
.cb-talk-signon-logo {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 20px;
  background: rgb(var(--c-accent) / 0.06);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  color: rgb(var(--c-accent) / 0.9);
}
.cb-talk-signon-icon {
  width: 160px;
  height: 160px;
  display: block;
}
.cb-talk-signon-wordmark {
  margin-top: 20px;
  font-family: 'VT323', monospace;
  font-size: 20px;
  letter-spacing: 0.06em;
  color: rgb(var(--c-fg) / 0.75);
  text-align: center;
}
.cb-talk-signon-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px 24px 8px;
}
.cb-talk-signon-form .cb-talk-field { font-size: 14px; }
.cb-talk-signon-status {
  font-family: 'VT323', monospace;
  font-size: 16px;
  color: rgb(var(--c-accent) / 0.9);
  font-style: italic;
}
.cb-talk-signon-error {
  font-family: 'VT323', monospace;
  font-size: 16px;
  color: rgb(var(--c-fg) / 0.9);
  background: rgb(var(--c-accent) / 0.06);
  border: 1px solid rgb(var(--c-accent) / 0.3);
  padding: 5px 7px;
}
.cb-talk-signon-actions {
  display: flex;
  justify-content: stretch;
  padding: 12px 24px 28px;
}
.cb-talk-signon-actions .cb-talk-signon-go {
  flex: 1 1 auto;
  min-height: 48px;
  font-size: 16px;
}

/* Desktop: pin the sign-on view back to its compact card form factor.
   The window is shrink-to-fit, so .cb-talk-signon's intrinsic width also
   sets the window width. */
:host(:not([mobile])) .cb-talk-signon {
  width: 220px;
  height: auto;
}
:host(:not([mobile])) .cb-talk-signon-logo {
  flex: 0 0 auto;
  padding: 22px 12px 16px;
}
:host(:not([mobile])) .cb-talk-signon-icon {
  width: 96px;
  height: 96px;
}
:host(:not([mobile])) .cb-talk-signon-wordmark {
  margin-top: 12px;
  font-size: 14px;
}
:host(:not([mobile])) .cb-talk-signon-form {
  gap: 10px;
  padding: 14px 14px 4px;
}
:host(:not([mobile])) .cb-talk-signon-form .cb-talk-field { font-size: 12px; }
/* Input keeps base.css's input sizing on desktop. Mobile bumps it via
   the rule below. */
:host([mobile]) .cb-talk-signon-form input {
  font-size: 18px;
  padding: 10px 12px;
}
:host(:not([mobile])) .cb-talk-signon-status { font-size: 12px; }
:host(:not([mobile])) .cb-talk-signon-error { font-size: 13px; }
:host(:not([mobile])) .cb-talk-signon-actions {
  justify-content: flex-end;
  padding: 8px 14px 14px;
}
:host(:not([mobile])) .cb-talk-signon-actions .cb-talk-signon-go {
  flex: 0 0 auto;
  min-height: 0;
  font-size: inherit;
}
.cb-talk-progressbar {
  height: 6px;
  background: rgb(var(--c-accent) / 0.06);
  border: 1px solid rgb(var(--c-accent) / 0.3);
  overflow: hidden;
  position: relative;
}
.cb-talk-progressbar-fill {
  position: absolute;
  left: 0; top: 0; bottom: 0;
  width: 30%;
  background: rgb(var(--c-accent) / 0.4);
  animation: cb-talk-progress 1.4s linear infinite;
}
@keyframes cb-talk-progress {
  0%   { left: -30%; }
  100% { left: 100%; }
}

/* ── buddy list ──────────────────────────────────────────────────────── */
.cb-talk-buddy-list {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  /* Min sizes enforced by cb-window via mountWindow's minWidth/minHeight —
     keeping them here too caused the inner column to overflow the body
     when the user dragged the resize grip to the floor. */
}
/* Banner, self header, and foot row don't shrink; the groups area
   between them is the flex child that scrolls. */
.cb-talk-buddy-list-banner,
.cb-talk-self,
.cb-talk-buddy-list-foot { flex: 0 0 auto; }
.cb-talk-buddy-list-banner {
  background: rgb(var(--c-accent) / 0.06);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  padding: 4px 8px;
  font-family: 'VT323', monospace;
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.7);
}
.cb-talk-self {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  padding: 6px 8px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
}
.cb-talk-self-info { flex: 1; min-width: 0; }
.cb-talk-self-name {
  font-family: 'VT323', monospace;
  font-size: 14px;
  color: rgb(var(--c-fg) / 0.9);
  letter-spacing: 0.03em;
}
.cb-talk-self-status {
  font-size: 12px;
  background: var(--bg-button);
}
.cb-talk-self-sharing {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  margin-top: 3px;
  font-family: 'VT323', monospace;
}
.cb-talk-self-sharing .cb-talk-buddy-activity {
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.7);
}
.cb-talk-buddy-list-body {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}
.cb-talk-group { margin: 0; }
.cb-talk-group-header {
  padding: 3px 8px;
  font-family: 'VT323', monospace;
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: rgb(var(--c-fg) / 0.7);
  background: rgb(var(--c-accent) / 0.05);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.2);
  cursor: var(--cursor-pointer);
}
.cb-talk-group-twisty {
  display: inline-block;
  width: 1em;
  color: rgb(var(--c-accent) / 0.7);
}
.cb-talk-group.collapsed .cb-talk-group-twisty { transform: rotate(-90deg); }
.cb-talk-group.collapsed .cb-talk-group-list { display: none; }
.cb-talk-group-count {
  color: rgb(var(--c-fg) / 0.45);
  font-size: 11px;
  margin-left: 4px;
}
.cb-talk-group-list { list-style: none; margin: 0; padding: 2px 0; }
.cb-talk-buddy-row, .cb-talk-room-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  font-family: 'VT323', monospace;
  font-size: 14px;
  color: rgb(var(--c-fg) / 0.85);
  cursor: var(--cursor-pointer);
}
/* Stack the screen name and any activity lines into a flex-column so the
   activity falls below the name. The wrapper takes the row's free space;
   min-width:0 lets the children's text-overflow ellipses actually kick in
   (a flex item's intrinsic min-width is its content otherwise). */
.cb-talk-buddy-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.15;
}
.cb-talk-buddy-activity {
  font-size: 11px;
  color: rgb(var(--c-fg) / 0.55);
  letter-spacing: 0.02em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: flex;
  align-items: center;
  gap: 4px;
}
.cb-talk-buddy-activity .px-icon {
  color: rgb(var(--c-accent) / 0.7);
  font-size: 10px;
}
.cb-talk-buddy-row:hover, .cb-talk-room-row:hover {
  background: rgb(var(--c-accent) / 0.1);
}
.cb-talk-buddy-row.is-selected, .cb-talk-room-row.is-selected {
  background: rgb(var(--c-accent) / 0.22);
  color: rgb(var(--c-fg) / 1);
}
.cb-talk-status-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.cb-talk-status-green {
  background: rgb(var(--c-accent) / 0.85);
  box-shadow: 0 0 0 1px rgb(var(--c-accent) / 0.4) inset;
}
.cb-talk-status-yellow {
  background: rgb(var(--c-accent) / 0.45);
  box-shadow: 0 0 0 1px rgb(var(--c-accent) / 0.6) inset;
}
.cb-talk-status-gray {
  background: rgb(var(--c-fg) / 0.25);
}
.cb-talk-buddy-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cb-talk-buddy-name.cb-talk-warned { text-decoration: line-through; opacity: 0.75; }
.cb-talk-warn-badge {
  font-family: 'VT323', monospace;
  font-size: 11px;
  background: rgb(var(--c-accent) / 0.2);
  color: rgb(var(--c-fg) / 0.85);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  padding: 0 4px;
  letter-spacing: 0.05em;
}
.cb-talk-offline-row { opacity: 0.65; }
.cb-talk-offline-row .cb-talk-buddy-name { color: rgb(var(--c-fg) / 0.6); }
.cb-talk-room-icon {
  font-family: 'VT323', monospace;
  color: rgb(var(--c-accent) / 0.8);
  width: 14px;
  text-align: center;
}
.cb-talk-room-count {
  font-size: 11px;
  color: rgb(var(--c-fg) / 0.5);
}
.cb-talk-room-join {
  color: rgb(var(--c-accent) / 0.85);
  font-style: italic;
}
.cb-talk-buddy-list-foot {
  display: flex;
  gap: 4px;
  padding: 6px;
  border-top: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
}
.cb-talk-buddy-list-foot .cb-talk-button { flex: 1; padding: 3px 0; }

/* Mobile buddy list: scale up the touch targets and densify-spacing so
   each row, group header, and footer button reaches ~44px. The compact
   desktop values stay as the base; this block lifts them on mobile. */
:host([mobile]) .cb-talk-self {
  padding: 12px 16px;
  gap: 12px;
  align-items: center;
}
:host([mobile]) .cb-talk-self-icon {
  width: 40px;
  height: 40px;
}
:host([mobile]) .cb-talk-self-name { font-size: 18px; }
:host([mobile]) .cb-talk-self-status {
  font-size: 16px;
  padding: 6px 26px 6px 8px;
  min-height: 36px;
}
:host([mobile]) .cb-talk-self-sharing .cb-talk-buddy-activity { font-size: 14px; }
:host([mobile]) .cb-talk-group-header {
  padding: 12px 16px;
  font-size: 14px;
  min-height: 44px;
  display: flex;
  align-items: center;
  gap: 6px;
}
:host([mobile]) .cb-talk-group-count { font-size: 13px; }
:host([mobile]) .cb-talk-group-list { padding: 4px 0; }
:host([mobile]) .cb-talk-buddy-row,
:host([mobile]) .cb-talk-room-row {
  padding: 10px 16px;
  font-size: 18px;
  min-height: 44px;
  gap: 12px;
}
:host([mobile]) .cb-talk-buddy-list-foot {
  gap: 8px;
  padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
  justify-content: space-around;
}
:host([mobile]) .cb-talk-buddy-list-foot .cb-talk-actionbtn {
  flex: 1;
  width: auto;
  height: 48px;
  min-width: 0;
}
:host([mobile]) .cb-talk-buddy-list-foot .cb-talk-actionbtn .px-icon {
  width: 24px;
  height: 24px;
}

/* Context menu, smiley picker, and @-mention autocomplete popovers live in
   the BUDDIES_POPOVER_CSS injection below — those floaters mount to
   document.body (outside every window's shadow), so their CSS lives on
   the global document. The in-window pieces (smiley toolbar button,
   inline @-mention chips) remain in this body sheet. */

/* ── IM window ───────────────────────────────────────────────────────── */
.cb-talk-im {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  /* Min sizes live on the cb-window (via mountWindow's minWidth/minHeight),
     not here — the inner min-height: 300px would expand past the body's
     height when the user pulls the resize grip to its floor, clipping
     the action bar at the bottom. */
}
.cb-talk-im-head {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 10px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
  font-family: 'VT323', monospace;
}
.cb-talk-im-name {
  font-size: 14px;
  letter-spacing: 0.04em;
  color: rgb(var(--c-fg) / 0.95);
}
.cb-talk-im-substatus {
  font-size: 11px;
  color: rgb(var(--c-fg) / 0.55);
}
.cb-talk-im-warnstrip {
  margin-left: auto;
  font-size: 11px;
  color: rgb(var(--c-fg) / 0.6);
  letter-spacing: 0.04em;
}
.cb-talk-im-warn-pct { color: rgb(var(--c-accent) / 0.9); }
.cb-talk-im-toolbar, .cb-talk-room-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-top: 1px solid rgb(var(--c-accent) / 0.2);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.2);
  background: rgb(var(--c-accent) / 0.04);
}
.cb-talk-tool {
  font-family: 'VT323', monospace;
  font-size: 13px;
  padding: 2px 8px;
  border: 1px solid rgb(var(--c-accent) / 0.3);
  background: var(--bg-button);
  color: rgb(var(--c-fg) / 0.8);
  cursor: var(--cursor-pointer);
  line-height: 16px;
  min-width: 22px;
}
.cb-talk-tool:hover { background: rgb(var(--c-accent) / 0.1); }
.cb-talk-tool.active {
  background: rgb(var(--c-accent) / 0.22);
  color: rgb(var(--c-fg) / 1);
}
.cb-talk-tool-color {
  display: inline-flex;
  align-items: center;
  padding: 0;
}
.cb-talk-tool-color input {
  border: 0;
  padding: 0;
  height: 20px;
  width: 24px;
  cursor: var(--cursor-pointer);
  background: transparent;
}
.cb-talk-smiley-picker { padding: 1px 4px; }

.cb-talk-im-log, .cb-talk-room-log {
  flex: 1 1 auto;
  /* Floor a few rows of log so the user can't crush the chat area to
     zero with the resize grip. cb-window's min-content measurement
     picks this up automatically as part of the resize floor.
     overflow-y still does the scrolling above this floor. */
  min-height: 80px;
  overflow-y: auto;
  padding: 6px 10px;
  background: var(--bg-window);
  font-family: 'Cairo', 'Geist Mono', sans-serif;
  font-size: 13px;
  line-height: 1.45;
  color: rgb(var(--c-fg) / 0.9);
}
/* Toolbar / input / actionbar shouldn't shrink — only the log scrolls. */
.cb-talk-im-toolbar, .cb-talk-room-toolbar,
.cb-talk-im-input, .cb-talk-room-input,
.cb-talk-im-actionbar,
.cb-talk-im-head, .cb-talk-room-head,
.cb-talk-im-typing {
  flex: 0 0 auto;
}
.cb-talk-msg-avatar {
  display: inline-block;
  width: 16px;
  height: 16px;
  vertical-align: -3px;
  margin-right: 4px;
  image-rendering: pixelated;
}
.cb-talk-msg, .cb-talk-room-msg {
  margin: 2px 0;
  /* Inline-flowing rows: name + space + body. Receipt is positioned
     after the text. standard chat style. */
  word-wrap: break-word;
}
.cb-talk-msg-system {
  margin: 4px 0;
  text-align: center;
  font-family: 'VT323', monospace;
  font-size: 12px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.5);
  font-style: italic;
}
.cb-talk-msg-system::before,
.cb-talk-msg-system::after {
  content: " — ";
  color: rgb(var(--c-accent) / 0.4);
}
.cb-talk-msg-who {
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.03em;
  margin-right: 6px;
}
.cb-talk-msg-self .cb-talk-msg-who { color: rgb(var(--c-accent) / 1); }
.cb-talk-msg-other .cb-talk-msg-who { color: rgb(var(--c-fg) / 0.85); }
.cb-talk-msg-ts {
  font-family: 'VT323', monospace;
  font-size: 11px;
  color: rgb(var(--c-fg) / 0.4);
  margin-left: 6px;
}
.cb-talk-msg-receipt {
  font-family: 'VT323', monospace;
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.4);
  margin-left: 6px;
}
.cb-talk-msg-receipt[data-state="delivered"] { color: rgb(var(--c-accent) / 0.7); }
.cb-talk-msg-receipt[data-state="read"]      { color: rgb(var(--c-accent) / 1); }

/* @-mentions ─────────────────────────────────────────────────────────
   Inline chip for any \`@name\` we recognized in message text. The -self
   modifier is for "the recipient was @-mentioned" so the chip pops out
   visually. The row-level mentions-self class gives the whole message a
   subtle background band so the user can spot it while scanning. */
.cb-talk-mention {
  font-weight: 600;
  color: rgb(var(--c-accent) / 0.95);
}
.cb-talk-mention-self {
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-fg) / 1);
  padding: 0 3px;
  border-radius: 2px;
}
.cb-talk-room-msg.cb-talk-msg-mentions-self {
  background: rgb(var(--c-accent) / 0.06);
  border-left: 2px solid rgb(var(--c-accent) / 0.8);
  padding-left: 6px;
  margin-left: -8px;
}
.cb-talk-im-typing {
  padding: 2px 10px;
  font-family: 'VT323', monospace;
  font-size: 12px;
  font-style: italic;
  color: rgb(var(--c-fg) / 0.55);
}
.cb-talk-im-input, .cb-talk-room-input {
  display: flex;
  gap: 6px;
  padding: 4px 6px;
  background: rgb(var(--c-accent) / 0.04);
}
.cb-talk-im-textarea, .cb-talk-room-textarea {
  flex: 1;
  resize: none;
  font-family: 'Cairo', 'Geist Mono', sans-serif;
  font-size: 13px;
  line-height: 1.4;
  padding: 4px 6px;
}
.cb-talk-im-actionbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-top: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.06);
}
.cb-talk-actionbar-spacer,
.cb-talk-toolbar-spacer { flex: 1; }

/* ── emoji (pixel-art) ───────────────────────────────────────────────── */
.cb-talk-emoji {
  display: inline-block;
  width: 16px;
  height: 16px;
  vertical-align: -3px;
  image-rendering: pixelated;
}
.cb-talk-smiley-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 4px;
}
.cb-talk-smiley-btn-img {
  display: block;
  width: 16px;
  height: 16px;
  image-rendering: pixelated;
}
/* The smiley-picker grid + .cb-talk-smiley-choice items, plus the @-mention
   autocomplete popover, live in BUDDIES_POPOVER_CSS below (body-mounted,
   global scope). Only the in-window smiley toolbar button stays here. */

/* Mobile IM window: drop the 380px floor, scale up the log + toolbar +
   textarea touch targets, and collapse the secondary action buttons
   (Warn/Block/Add Buddy/Get Info) so the action bar fits Send + avatar.
   The hidden actions stay reachable via the buddy-list context menu. */
:host([mobile]) .cb-talk-im {
  min-width: 0;
  min-height: 0;
}
:host([mobile]) .cb-talk-im-head {
  padding: 10px 14px;
  gap: 10px;
}
:host([mobile]) .cb-talk-im-name { font-size: 18px; }
:host([mobile]) .cb-talk-im-substatus { font-size: 13px; }
:host([mobile]) .cb-talk-im-log {
  padding: 10px 14px;
  font-size: 15px;
}
:host([mobile]) .cb-talk-im-toolbar {
  gap: 6px;
  padding: 6px 8px;
}
:host([mobile]) .cb-talk-im-toolbar .cb-talk-tool {
  font-size: 15px;
  padding: 6px 10px;
  min-width: 36px;
  min-height: 36px;
}
:host([mobile]) .cb-talk-im-toolbar .cb-talk-tool .px-icon {
  width: 18px;
  height: 18px;
}
:host([mobile]) .cb-talk-im-toolbar .cb-talk-tool-color input {
  height: 28px;
  width: 32px;
}
:host([mobile]) .cb-talk-im-toolbar .cb-talk-smiley-btn-img {
  width: 22px;
  height: 22px;
}
:host([mobile]) .cb-talk-im-input { padding: 8px 10px; }
:host([mobile]) .cb-talk-im-textarea {
  font-size: 16px;
  padding: 8px 10px;
  min-height: 44px;
}
:host([mobile]) .cb-talk-im-actionbar {
  gap: 8px;
  padding: 8px 10px calc(8px + env(safe-area-inset-bottom));
}
:host([mobile]) .cb-talk-im-warn,
:host([mobile]) .cb-talk-im-block,
:host([mobile]) .cb-talk-im-addbuddy,
:host([mobile]) .cb-talk-im-getinfo { display: none; }
:host([mobile]) .cb-talk-im-send {
  min-height: 48px;
  padding: 0 18px;
  font-size: 15px;
  flex-direction: row;
  gap: 6px;
}
:host([mobile]) .cb-talk-im-send .px-icon {
  width: 20px;
  height: 20px;
}

.cb-talk-im-avatar {
  flex: 0 0 auto;
  width: 48px;
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 6px;
  border: 1px solid rgb(var(--c-accent) / 0.35);
  background: rgb(var(--c-accent) / 0.06);
  padding: 1px;
}
.cb-talk-im-avatar-img {
  display: block;
  width: 44px;
  height: 44px;
}
.cb-talk-actionbtn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-family: 'VT323', monospace;
  font-size: 11px;
  letter-spacing: 0.05em;
  padding: 4px 8px 2px;
  border: 1px solid transparent;
  background: transparent;
  color: rgb(var(--c-fg) / 0.75);
  cursor: var(--cursor-pointer);
  min-width: 54px;
  line-height: 1;
}
/* Buddy-list footer buttons are icon-only — square them. The IM window
   uses the same class but keeps its labels, so we scope this override. */
.cb-talk-buddy-list-foot .cb-talk-actionbtn {
  width: 32px;
  height: 32px;
  min-width: 0;
  padding: 0;
  justify-content: center;
}
.cb-talk-actionbtn svg { display: block; }
.cb-talk-actionbtn:hover {
  background: rgb(var(--c-accent) / 0.08);
  border-color: rgb(var(--c-accent) / 0.25);
  color: rgb(var(--c-fg) / 1);
}
.cb-talk-actionbtn:active {
  background: rgb(var(--c-accent) / 0.18);
}
.cb-talk-actionbtn-primary {
  color: rgb(var(--c-accent) / 1);
}
.cb-talk-actionbtn-primary:hover {
  background: rgb(var(--c-accent) / 0.12);
  border-color: rgb(var(--c-accent) / 0.4);
}

/* ── chat room ───────────────────────────────────────────────────────── */
.cb-talk-room {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  /* Min sizes enforced at the cb-window level (mountWindow's minWidth/minHeight)
     so the inner content can't expand past the body and clip the input row. */
}
.cb-talk-room-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
}
.cb-talk-room-topic {
  flex: 1;
  min-width: 0;
  font-family: 'VT323', monospace;
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.55);
  font-style: italic;
  min-height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cb-talk-room-body { flex: 1; display: flex; min-height: 0; }
/* min-height: 0 here is critical — without it the column's intrinsic
   min-height equals its content height and the inner log can't shrink
   or scroll, which pushes the input bar off the bottom of the window. */
.cb-talk-room-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
/* Pin the toolbar and input row so the log between the room-head and
   them is the only flex child that grows + scrolls. */
.cb-talk-room-toolbar,
.cb-talk-room-input { flex: 0 0 auto; }
.cb-talk-room-log {
  flex: 1 1 auto;
  min-height: 0;
}
.cb-talk-room-members {
  width: 140px;
  border-left: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
  display: flex;
  flex-direction: column;
}
.cb-talk-room-members-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 8px;
  font-family: 'VT323', monospace;
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: rgb(var(--c-fg) / 0.7);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.2);
}
.cb-talk-room-members-close {
  display: none; /* desktop hides; mobile shows */
  background: transparent;
  border: 0;
  padding: 4px;
  color: rgb(var(--c-fg) / 0.7);
  cursor: var(--cursor-pointer);
}
/* Members toggle button — only meaningful on mobile (the panel is always
   visible on desktop). */
.cb-talk-room-members-btn { display: none; }
.cb-talk-room-members-list {
  list-style: none;
  margin: 0;
  padding: 4px 0;
  overflow-y: auto;
}
.cb-talk-room-member {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  font-family: 'VT323', monospace;
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.85);
  cursor: var(--cursor-default);
}
.cb-talk-room-member:hover { background: rgb(var(--c-accent) / 0.1); }
.cb-talk-op-badge {
  color: rgb(var(--c-accent) / 1);
  font-size: 12px;
}

/* Mobile chat room: drop the desktop's 480px floor, hide the side member
   list (it's secondary on phone-sized viewports), and pump up touch
   targets in the toolbar and input row. */
:host([mobile]) .cb-talk-room {
  min-width: 0;
  min-height: 0;
}
:host([mobile]) .cb-talk-room-head {
  padding: 10px 14px;
  gap: 10px;
}
:host([mobile]) .cb-talk-room-topic { font-size: 15px; min-height: 22px; }
:host([mobile]) .cb-talk-room-head .cb-talk-tool {
  font-size: 14px;
  padding: 6px 12px;
  min-height: 36px;
}
/* The side member list becomes a slide-in drawer on mobile. It lives
   inside .cb-talk-room-body (which is the positioning context), starts
   off-screen, and slides in when the room root has .cb-show-members. */
:host([mobile]) .cb-talk-room-body { position: relative; }
:host([mobile]) .cb-talk-room-members {
  position: absolute;
  inset: 0;
  width: 100%;
  background: var(--bg-window);
  transform: translateX(100%);
  transition: transform 0.2s ease-out;
  z-index: 2;
}
:host([mobile]) .cb-talk-room.cb-show-members .cb-talk-room-members {
  transform: translateX(0);
}
:host([mobile]) .cb-talk-room-members-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 36px;
  padding: 6px 10px;
}
:host([mobile]) .cb-talk-room-members-btn .px-icon {
  width: 18px;
  height: 18px;
}
:host([mobile]) .cb-talk-room-members-head {
  padding: 12px 14px;
  font-size: 14px;
  min-height: 44px;
}
:host([mobile]) .cb-talk-room-members-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 36px;
  min-height: 36px;
  padding: 6px;
}
:host([mobile]) .cb-talk-room-members-close .px-icon {
  width: 18px;
  height: 18px;
}
:host([mobile]) .cb-talk-room-member {
  padding: 10px 14px;
  font-size: 16px;
  min-height: 44px;
}
:host([mobile]) .cb-talk-room-log {
  padding: 10px 14px;
  font-size: 15px;
}
:host([mobile]) .cb-talk-room-toolbar {
  gap: 6px;
  padding: 6px 8px;
}
:host([mobile]) .cb-talk-room-toolbar .cb-talk-tool {
  font-size: 15px;
  padding: 6px 10px;
  min-width: 36px;
  min-height: 36px;
}
:host([mobile]) .cb-talk-room-toolbar .cb-talk-tool .px-icon {
  width: 18px;
  height: 18px;
}
:host([mobile]) .cb-talk-room-toolbar .cb-talk-tool-color input {
  height: 28px;
  width: 32px;
}
:host([mobile]) .cb-talk-room-toolbar .cb-talk-smiley-btn-img {
  width: 22px;
  height: 22px;
}
:host([mobile]) .cb-talk-room-input {
  gap: 8px;
  padding: 8px 10px calc(8px + env(safe-area-inset-bottom));
  align-items: stretch;
}
:host([mobile]) .cb-talk-room-textarea {
  font-size: 16px;
  padding: 8px 10px;
  min-height: 44px;
}
:host([mobile]) .cb-talk-room-input .cb-talk-room-send {
  min-height: 44px;
  padding: 0 18px;
  font-size: 15px;
}

/* ── join chat, invite, prefs, get info ──────────────────────────────── */
.cb-talk-join, .cb-talk-invite, .cb-talk-prefs, .cb-talk-getinfo {
  width: 300px;
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.cb-talk-join-title, .cb-talk-invite-title, .cb-talk-prefs-title {
  font-family: 'VT323', monospace;
  font-size: 16px;
  letter-spacing: 0.05em;
  color: rgb(var(--c-fg) / 0.95);
  padding-bottom: 6px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
}
/* Field-label wrappers in the Join Chat / Preferences dialogs were
   <label> elements; the migrated bodies use Box.cb-talk-field instead,
   which is already defined in the shared building-blocks section at
   the top of this sheet. This selector block is the legacy fallback
   for code paths still using FieldLabel — kept harmless if unused. */
.cb-talk-join label, .cb-talk-prefs label:not(.cb-talk-checkbox) {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-family: 'VT323', monospace;
  font-size: 12px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: rgb(var(--c-fg) / 0.55);
}
/* Visual chrome from .cb-actions in base.css. */
.cb-talk-invite-body {
  font-family: 'Cairo', sans-serif;
  font-size: 13px;
  line-height: 1.5;
  color: rgb(var(--c-fg) / 0.9);
}
/* Emphasized "from" + "room" labels in the invite sentence. They used
   to be <strong> tags (now Labels) so re-assert the bold weight via
   class instead of relying on the HTML element. The Label widget's
   default is display:block — we want inline-flow inside the sentence. */
.cb-talk-invite-from,
.cb-talk-invite-room {
  display: inline;
  font-weight: bold;
}
/* ── Edit Away Message dialog ────────────────────────────────────────── */
.cb-talk-away {
  width: 380px;
  padding: 14px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.cb-talk-away-title {
  font-family: 'VT323', monospace;
  font-size: 16px;
  letter-spacing: 0.05em;
  color: rgb(var(--c-fg) / 0.95);
  padding-bottom: 6px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
}
.cb-talk-away-hint {
  font-family: 'VT323', monospace;
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.55);
  letter-spacing: 0.02em;
}
.cb-talk-away-message {
  width: 100%;
  font-family: 'Comic Neue', 'Comic Sans MS', cursive;
  font-weight: 700;
  font-size: 18px;
  line-height: 1.35;
  padding: 10px 12px;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.08);
  color: rgb(var(--c-accent) / 1);
  resize: vertical;
  min-height: 90px;
  box-sizing: border-box;
}
.cb-talk-away-message:focus {
  outline: 1px solid rgb(var(--c-accent) / 0.6);
  outline-offset: -1px;
}
.cb-talk-away-vars {
  font-family: 'VT323', monospace;
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.55);
  letter-spacing: 0.02em;
}
/* %n / %d / %t token labels in the var-legend. Used to be <strong>;
   the migrated body uses Label with .cb-talk-away-var so the bold
   weight + accent color come from the class, not the HTML element.
   Label's recipe defaults display:block — force inline so the legend
   reads as a single flowing line. */
.cb-talk-away-var {
  display: inline;
  color: rgb(var(--c-accent) / 0.9);
  font-weight: 400;
}
.cb-talk-away-actions {
  /* Visual chrome from .cb-actions in base.css. */
  padding-top: 4px;
  border-top: 1px solid rgb(var(--c-accent) / 0.2);
}

.cb-talk-getinfo-head { display: flex; gap: 10px; align-items: center; }
.cb-talk-getinfo-name {
  font-family: 'VT323', monospace;
  font-size: 16px;
  color: rgb(var(--c-fg) / 0.95);
}
.cb-talk-getinfo-status {
  font-family: 'VT323', monospace;
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.55);
}
.cb-talk-getinfo-section {
  font-family: 'Cairo', sans-serif;
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.9);
}
.cb-talk-getinfo-label {
  font-family: 'VT323', monospace;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: rgb(var(--c-fg) / 0.5);
  margin-bottom: 2px;
}
.cb-talk-getinfo-profile {
  padding: 5px 7px;
  background: rgb(var(--c-accent) / 0.04);
  border: 1px solid rgb(var(--c-accent) / 0.2);
  min-height: 30px;
}
.cb-talk-getinfo-pubkey {
  display: block;
  padding: 5px 7px;
  background: rgb(var(--c-accent) / 0.04);
  border: 1px solid rgb(var(--c-accent) / 0.2);
  font-family: 'Geist Mono', monospace;
  font-size: 10px;
  word-break: break-all;
  color: rgb(var(--c-fg) / 0.75);
}
.cb-talk-getinfo-warn {
  font-family: 'Bitcount Single Ink', 'VT323', monospace;
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.85);
}
`;

export const styleSheet = new CSSStyleSheet();
styleSheet.replaceSync(BUDDIES_BODY_CSS);

// Popover / context-menu / autocomplete styles — GLOBAL document scope.
// Unlike the body sheet above (adopted into each window's shadow root),
// these rules style content that js/apps/buddies/popover.js appends to
// document.body: right-click context menus, the smiley picker, and the
// @-mention autocomplete. Those floaters live OUTSIDE every window's
// shadow, so a shadow-scoped sheet can't reach them. Same global-by-design
// exception other apps use for body-mounted floaters. Inlined from the
// former js/apps/buddies/popover-styles.css (deleted in the Phase 2 sweep).
const BUDDIES_POPOVER_CSS = `
/* ── context menu ────────────────────────────────────────────────────── */
.cb-talk-context-menu {
  position: fixed;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.55);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  z-index: 9999;
  font-family: 'VT323', monospace;
  font-size: 14px;
  min-width: 180px;
  padding: 2px 0;
}
.cb-talk-context-item {
  padding: 3px 14px;
  color: rgb(var(--c-fg) / 0.85);
  cursor: var(--cursor-pointer);
}
.cb-talk-context-item:hover {
  background: rgb(var(--c-accent) / 0.2);
  color: rgb(var(--c-fg) / 1);
}

/* ── smiley picker popover ───────────────────────────────────────────── */
.cb-talk-smiley-popover {
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.55);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  padding: 4px;
  display: grid;
  grid-template-columns: repeat(4, 28px);
  gap: 2px;
  z-index: 10000;
}
.cb-talk-smiley-choice {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  padding: 0;
  cursor: var(--cursor-pointer);
}
.cb-talk-smiley-choice:hover {
  background: rgb(var(--c-accent) / 0.12);
  border-color: rgb(var(--c-accent) / 0.4);
}
.cb-talk-smiley-choice img {
  width: 16px;
  height: 16px;
  image-rendering: pixelated;
  pointer-events: none;
}

/* ── @-mention autocomplete popover ──────────────────────────────────────
   Anchored above the composer textarea, shows up to ~8 candidate members.
   Keyboard nav uses .active for the currently-highlighted row. */
.cb-talk-mention-popover {
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.55);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  padding: 2px;
  z-index: 10000;
  min-width: 160px;
  max-height: 200px;
  overflow-y: auto;
}
.cb-talk-mention-menu {
  list-style: none;
  margin: 0;
  padding: 0;
}
.cb-talk-mention-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  font-family: 'VT323', monospace;
  font-size: 14px;
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
}
.cb-talk-mention-item:hover,
.cb-talk-mention-item.active {
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-fg) / 1);
}
.cb-talk-mention-item img {
  width: 16px;
  height: 16px;
  image-rendering: pixelated;
  flex: 0 0 auto;
}
`;

injectGlobalCss(BUDDIES_POPOVER_CSS);

import * as signon from "./signon-view.js";
import * as buddyList from "./buddy-list-view.js";
import * as imView from "./im-window-view.js";
import * as roomView from "./chat-room-view.js";
import * as joinChat from "./join-chat-view.js";
import * as prefs from "./prefs-view.js";
import * as invite from "./invite-view.js";
import * as getinfo from "./getinfo-view.js";

import { loadOrCreate as loadIdentity, current as currentIdentity } from "../../identity.js";
import { ensureOnline, networkState, SELF } from "../../network/index.js";
import {
  getLobby,
  getLobbyActions,
  signOff as netSignOff,
  rejoinLobby as netRejoinLobby,
  sign,
  newMsgId,
} from "../../buddies/net.js";
import {
  start as startPresence,
  stop as stopPresence,
  announceGoodbye,
  findPeerByPubkey,
  getRecord,
  broadcastPresence,
  TOPIC_PRESENCE_CHANGED,
} from "../../buddies/presence.js";
import { on as busOn } from "../../bus.js";
import { verify, encryptForPeer, decryptFromPeer } from "../../buddies/protocol.js";
import { issueWarn, handleIncomingWarn } from "./warnings.js";
import { doorOpen, doorSlam } from "../../buddies/sounds.js";
import { isInRoom } from "./rooms.js";
import { beginAutoAway, endAutoAway, getStatus as getMyStatus } from "../../buddies/presence.js";
import { screensaverActive } from "../../screensaver-orchestrator.js";
import { log, dbg, warn, shortPub, installDumper } from "../../buddies/debug.js";
import { getRoster as rosterDump } from "../../buddies/presence.js";
import { listJoinedRooms } from "../../buddies/net.js";
import { add as addTray, remove as removeTray, update as updateTray } from "../../taskbar/tray.js";
import { openContextMenu } from "../../context-menu.js";
import { alertDialog, confirmDialog, promptDialog } from "../../dialog.js";
import { toggleAppVisibility, quitApp } from "../../app-registry.js";

const STATUS_LABEL = {
  available: "Available",
  away: "Away",
  idle: "Idle",
  invisible: "Invisible",
  offline: "Offline",
};

const ALONE_REJOIN_THRESHOLD_MS = 45_000;
const MAX_LONELY_REJOINS = 3;
const WATCHDOG_INTERVAL_MS = 30_000;
const SILENCE_THRESHOLD_MS = 3 * 60_000;
const SUSPENSION_THRESHOLD_MS = 5 * 60_000;

export function create() {
  return buildInstance();
}

function buildInstance() {
  // ── Per-process state. Replaces every module-level let that used to
  // hold cross-window state. Lives in this closure for the lifetime of
  // the Buzz instance; the registry releases it during maybeQuit and
  // a fresh launch builds a new bag.
  const ctx = {
    signedOn: false,
    /** @type {(() => void) | null} */
    unsubTrayPresence: null,
    /** @type {(() => void) | null} */
    unsubSaver: null,
    /** @type {Promise<(() => void) | null> | null} */
    unsubPendingFlush: null,
    onlineNow: /** @type {Set<string>} */ (new Set()),
    signedOnSetupDone: false,
    // Disconnection-detection state.
    /** @type {ReturnType<typeof setInterval> | null} */
    watchdogTimer: null,
    lastInboundTs: 0,
    /** @type {(() => void) | null} */
    unsubInbound: null,
    everSeenPeer: false,
    lastHiddenAt: 0,
    lonelyRejoinAttempts: 0,
    silenceRejoinTried: false,
    signedOnAt: 0,
    /** @type {Promise<void> | null} */
    reconnectInFlight: null,
    autoRepliedThisSession: /** @type {Set<string>} */ (new Set()),
  };

  function trayLabel() {
    if (!ctx.signedOn) return "Buzz — Offline";
    return "Buzz — " + (STATUS_LABEL[getMyStatus()] || "Available");
  }

  function refreshTrayLabel() {
    // tray.update silently no-ops when the id isn't registered.
    updateTray("buddies", { label: trayLabel() });
  }

  function ensureTrayIcon() {
    // tray.add is idempotent.
    addTray({
      id: "buddies",
      label: trayLabel(),
      icon: "px-users",
      onClick: () => toggleAppVisibility("buddies"),
      onContextMenu: (e) =>
        openContextMenu(e.clientX, e.clientY, [{ label: "Quit", action: () => quitApp("buddies") }]),
    });
    if (!ctx.unsubTrayPresence)
      ctx.unsubTrayPresence = busOn(TOPIC_PRESENCE_CHANGED, refreshTrayLabel);
  }

  function isVisible() {
    return signon.isVisible() || buddyList.isVisible();
  }

  function openIm(pubkey) {
    if (!pubkey) return;
    imView.openFor(pubkey);
  }

  async function mount() {
    await signon.mount();
  }

  async function show() {
    ensureTrayIcon();
    await loadIdentity();
    if (!ctx.signedOn) {
      await signon.show();
    } else {
      await buddyList.show();
    }
  }

  function hide() {
    if (ctx.signedOn) {
      buddyList.hide();
    } else {
      signon.hide();
    }
  }

  // Full teardown. Sign off the network (if signed on), hide any open
  // view, drop the tray icon. The registry's loaded-map eviction means
  // the next launch re-imports cleanly.
  function onQuit() {
    if (ctx.signedOn) {
      try {
        netSignOff();
      } catch {
        /* ignore */
      }
      ctx.signedOn = false;
    }
    try {
      buddyList.hide();
    } catch {
      /* ignore */
    }
    try {
      signon.hide();
    } catch {
      /* ignore */
    }
    if (ctx.unsubTrayPresence) {
      ctx.unsubTrayPresence();
      ctx.unsubTrayPresence = null;
    }
    removeTray("buddies");
  }

  // Runs the moment the Trystero room exists and actions are registered.
  // Wiring recv handlers HERE — before the stabilization wait + WebRTC
  // probe — means initial presence broadcasts from already-connected peers
  // land in our roster instead of getting dropped.
  function handleActionsReady(room) {
    startPresence(room);
    wireLobbyHandlers();
    imView.startWatchingPresence();
    // Broadcast our presence as soon as recv is wired so other peers see
    // us immediately, even before the WebRTC probe finishes locally.
    broadcastPresence();
  }

  async function handleSignedOn() {
    ctx.signedOn = true;
    refreshTrayLabel();
    const lobby = getLobby();
    if (!lobby) return;
    // Defensive: if for some reason onActionsReady wasn't called (e.g.
    // future refactor breaks it), make sure handlers + presence are wired.
    if (!ctx.signedOnSetupDone) handleActionsReady(lobby);
    ctx.signedOnSetupDone = false;
    // First-run hint: print pubkey to console so the user can paste it into
    // curated-rooms.js if they want to own the curated lobby.
    const id = currentIdentity();
    console.log("[Buddies] your signing pubkey is:", id.signingPubkey);
    // Re-broadcast presence now that the WebRTC channel is fully proven.
    await broadcastPresence();
    // Bridge the screensaver state to presence: flip to Away while a saver
    // runs, restore on dismiss. beginAutoAway / endAutoAway are no-ops if
    // the user has manually changed status in the meantime.
    ctx.unsubSaver = screensaverActive.on((active, prev) => {
      if (prev === undefined) return;
      if (active) beginAutoAway("Away from keyboard (screen saver).");
      else endAutoAway();
    });
    setupPendingFlush();
    setupDisconnectionDetection();
    await doorOpen();
    signon.hide();
    await buddyList.show();
  }

  async function handleSignOff({ reason = "" } = {}) {
    if (!ctx.signedOn) return;
    teardownDisconnectionDetection();
    if (ctx.unsubSaver) {
      ctx.unsubSaver();
      ctx.unsubSaver = null;
    }
    if (ctx.unsubPendingFlush) {
      Promise.resolve(ctx.unsubPendingFlush).then((fn) => fn && fn());
      ctx.unsubPendingFlush = null;
    }
    // Sound is best-effort — don't let an audio failure block sign-off.
    try {
      await doorSlam();
    } catch (e) {
      console.warn("[Buddies] doorSlam failed", e);
    }
    try {
      await announceGoodbye();
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
    netSignOff();
    stopPresence();
    imView.closeAll();
    imView.stopWatchingPresence();
    roomView.closeAll();
    ctx.signedOn = false;
    refreshTrayLabel();
    buddyList.hide();
    setTimeout(() => {
      signon.show().then(() => {
        if (reason) signon.setError(reason);
      });
    }, 80);
  }

  // ── Pending message flush on buddy-online transition ─────────────────
  // We need to detect the EDGE from offline→online for each buddy, not just
  // "have we ever seen this pubkey." A buddy who was online, then went
  // offline, then comes back must trigger another flush.
  function setupPendingFlush() {
    ctx.onlineNow.clear();
    ctx.unsubPendingFlush = (async () => {
      const { getRoster } = await import("../../buddies/presence.js");
      return busOn(TOPIC_PRESENCE_CHANGED, () => {
        const myPub = currentIdentity().signingPubkey;
        const current = new Set(
          getRoster()
            .map((p) => p.pubkey)
            .filter(Boolean),
        );
        // Newly online → flush any pending DMs.
        for (const pk of current) {
          if (pk === myPub) continue;
          if (ctx.onlineNow.has(pk)) continue;
          ctx.onlineNow.add(pk);
          imView
            .flushPendingFor(pk)
            .catch((e) => console.warn("[Buddies] flushPendingFor failed", e));
        }
        // Newly offline → drop from set so a future return triggers flush.
        for (const pk of ctx.onlineNow) {
          if (!current.has(pk)) ctx.onlineNow.delete(pk);
        }
      });
    })();
  }

  // ── Disconnection detection ──────────────────────────────────────────
  // Trystero doesn't expose a single "transport disconnected" event we can
  // rely on. We detect it three ways:
  //   1. window 'offline' event — laptop wifi drops, etc.
  //   2. Watchdog: if we used to have peers and now there's been no peer
  //      presence traffic for 3× the heartbeat interval (~3 min), assume
  //      the WebRTC channel rotted. Heartbeats from peers should arrive
  //      every 60s; missing 3 in a row is decisive.
  //   3. Page becoming visible after being hidden for >5 min — the OS may
  //      have suspended all networking; safer to force a clean reconnect.
  function noteInbound() {
    ctx.lastInboundTs = Date.now();
  }

  function setupDisconnectionDetection() {
    ctx.lastInboundTs = Date.now();
    ctx.signedOnAt = Date.now();
    ctx.lonelyRejoinAttempts = 0;
    ctx.silenceRejoinTried = false;
    ctx.everSeenPeer = false;
    window.addEventListener("offline", onBrowserOffline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // Watch presence: any verified inbound presence updates lastInboundTs.
    // Also note when we first see a peer in the roster.
    import("../../buddies/presence.js").then(({ getRoster }) => {
      ctx.unsubInbound = busOn(TOPIC_PRESENCE_CHANGED, () => {
        const r = getRoster();
        if (r.length > 0) {
          ctx.everSeenPeer = true;
          noteInbound();
        }
      });
    });
    ctx.watchdogTimer = setInterval(tickWatchdog, WATCHDOG_INTERVAL_MS);
  }

  function teardownDisconnectionDetection() {
    window.removeEventListener("offline", onBrowserOffline);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (ctx.unsubInbound) {
      ctx.unsubInbound();
      ctx.unsubInbound = null;
    }
    if (ctx.watchdogTimer) {
      clearInterval(ctx.watchdogTimer);
      ctx.watchdogTimer = null;
    }
  }

  function onBrowserOffline() {
    console.warn("[Buddies] browser went offline");
    handleSignOff({ reason: "You went offline. Sign on again to reconnect." });
  }

  function onVisibilityChange() {
    if (document.hidden) {
      ctx.lastHiddenAt = Date.now();
      return;
    }
    // Just became visible after being hidden for a while. Re-broadcast
    // presence so peers (who may have given up on us) re-pair, and let
    // the silence watchdog catch a *real* dead-channel disconnect on its
    // own 3-minute timer. The previous behavior forced a sign-off here,
    // which was noisy — Trystero's torrent strategy re-announces on its
    // own and usually recovers without ceremony.
    if (ctx.lastHiddenAt && Date.now() - ctx.lastHiddenAt > SUSPENSION_THRESHOLD_MS) {
      log(
        "tab visible after >" +
          SUSPENSION_THRESHOLD_MS / 60000 +
          "min hidden — re-broadcasting presence",
      );
      broadcastPresence();
    }
    ctx.lastHiddenAt = 0;
  }

  function tickWatchdog() {
    // Have we seen anyone yet this session? If not, try a silent rejoin
    // a few times — sometimes BitTorrent trackers don't pair the two
    // peers up on the first announce, and a fresh announce fixes it.
    if (!ctx.everSeenPeer) {
      const aloneFor = Date.now() - ctx.signedOnAt;
      if (aloneFor > ALONE_REJOIN_THRESHOLD_MS && ctx.lonelyRejoinAttempts < MAX_LONELY_REJOINS) {
        ctx.lonelyRejoinAttempts++;
        log(
          "alone for",
          Math.round(aloneFor / 1000),
          "sec — silent rejoin attempt",
          ctx.lonelyRejoinAttempts,
        );
        reconnect({ silent: true }).catch((e) => console.warn("[Buddies] silent rejoin failed", e));
      }
      return;
    }
    // We've seen peers before but it's gone quiet for too long. Try one
    // silent rejoin before escalating to a forced sign-off — usually
    // recovers without ever showing the Sign On dialog.
    const silentFor = Date.now() - ctx.lastInboundTs;
    if (silentFor > SILENCE_THRESHOLD_MS) {
      if (!ctx.silenceRejoinTried) {
        ctx.silenceRejoinTried = true;
        log("silent for", Math.round(silentFor / 1000), "sec — attempting silent rejoin");
        reconnect({ silent: true })
          .then(() => {
            ctx.lastInboundTs = Date.now();
          })
          .catch(() => {
            console.warn("[Buddies] silent rejoin failed, forcing sign-off");
            handleSignOff({
              reason: "Lost connection to the chat network. Sign on again to reconnect.",
            });
          });
      }
    }
  }

  // Reconnect the lobby without showing Sign On. Reuses the same handler-
  // wiring path as initial sign-on (`handleActionsReady`) so behavior on
  // the new room is identical to fresh sign-on.
  async function reconnect({ silent = false } = {}) {
    if (!ctx.signedOn) return;
    if (ctx.reconnectInFlight) return ctx.reconnectInFlight;
    if (!silent) {
      const banner = buddyList.showBanner || (() => {});
      banner("Reconnecting…", "info");
    }
    // Tear down any state attached to the old room before swapping it.
    stopPresence();
    imView.stopWatchingPresence();
    ctx.reconnectInFlight = (async () => {
      try {
        // No-op if the network is already up; otherwise dials before
        // attempting to rejoin the lobby. Lets reconnect survive a
        // network disconnect that happened underneath us.
        await ensureOnline();
        await netRejoinLobby({
          onActionsReady: (room) => {
            startPresence(room);
            wireLobbyHandlers();
            imView.startWatchingPresence();
            broadcastPresence();
          },
        });
        ctx.lastInboundTs = Date.now();
        ctx.signedOnAt = Date.now();
        log("reconnect: completed");
        if (!silent) (buddyList.showBanner || (() => {}))("");
      } finally {
        ctx.reconnectInFlight = null;
      }
    })();
    return ctx.reconnectInFlight;
  }

  function wireLobbyHandlers() {
    const actions = getLobbyActions();
    if (!actions) return;

    // Map a peerId to a roster record; the SELF loopback target (used when
    // you message yourself) resolves to our own identity, since we're never
    // in our own roster.
    function recordFor(peerId) {
      if (peerId === SELF) {
        const me = currentIdentity();
        return { pubkey: me.signingPubkey, screenName: me.screenName };
      }
      return getRecord(peerId);
    }

    actions.recvIm(async (payload, peerId) => {
      if (!payload || !payload.sig) {
        warn("im: dropped malformed payload from", peerId);
        return;
      }
      const rec = recordFor(peerId);
      if (!rec) {
        warn("im: no roster record for peerId", peerId, "— peer arrived before presence?");
        return;
      }
      const { sig, ...inner } = payload;
      const ok = await verify(inner, sig, rec.pubkey);
      if (!ok) {
        warn("im: signature FAILED from", shortPub(rec.pubkey));
        return;
      }
      log("im recv:", shortPub(rec.pubkey), "msgId=" + inner.msgId);
      // Render + persist via im-view.
      await imView.onIncoming({
        pubkey: rec.pubkey,
        screenName: rec.screenName,
        msgId: inner.msgId,
        body: inner.body,
        ts: inner.ts,
      });
      // Auto-ack.
      const id = currentIdentity();
      const ackPayload = { msgId: inner.msgId, ts: Date.now() };
      const ackSig = await sign(ackPayload, id.signingPrivateKey);
      try {
        await actions.sendAck({ ...ackPayload, sig: ackSig }, peerId);
      } catch {}
      // Auto-reply if away (once per away session per buddy) — never to self.
      if (peerId !== SELF) await maybeAutoReplyAway(rec.pubkey, peerId);
    });

    actions.recvAck(async (payload, peerId) => {
      if (!payload || !payload.sig) return;
      const rec = recordFor(peerId);
      if (!rec) return;
      const { sig, ...inner } = payload;
      const ok = await verify(inner, sig, rec.pubkey);
      if (!ok) {
        warn("ack: sig FAILED from", shortPub(rec.pubkey));
        return;
      }
      dbg("ack recv:", shortPub(rec.pubkey), "msgId=" + inner.msgId);
      await imView.onAck(rec.pubkey, inner.msgId);
    });

    actions.recvRead(async (payload, peerId) => {
      if (!payload || !payload.sig) return;
      const rec = recordFor(peerId);
      if (!rec) return;
      const { sig, ...inner } = payload;
      const ok = await verify(inner, sig, rec.pubkey);
      if (!ok) {
        warn("read: sig FAILED from", shortPub(rec.pubkey));
        return;
      }
      dbg("read recv:", shortPub(rec.pubkey), "count=" + (inner.msgIds || []).length);
      await imView.onRead(rec.pubkey, inner.msgIds || []);
    });

    actions.recvInvite(async (envelope, peerId) => {
      if (!envelope) return;
      const rec = getRecord(peerId);
      if (!rec || !rec.ecdhPubkey) return;
      const id = currentIdentity();
      let inner;
      try {
        inner = await decryptFromPeer(envelope, id.ecdhPrivateKey, rec.ecdhPubkey);
      } catch {
        return;
      }
      if (!inner || !inner.roomSlug) return;
      await invite.showInvite({
        fromName: rec.screenName,
        fromPubkey: rec.pubkey,
        roomSlug: inner.roomSlug,
        password: inner.password || null,
      });
    });

    actions.recvWarn(async (payload) => {
      await handleIncomingWarn(payload);
      buddyList.render();
    });

    actions.recvTyping(async (payload, peerId) => {
      if (!payload || !payload.sig) return;
      const rec = getRecord(peerId);
      if (!rec) return;
      const { sig, ...inner } = payload;
      const ok = await verify(inner, sig, rec.pubkey);
      if (!ok) {
        warn("typing: sig FAILED from", shortPub(rec.pubkey));
        return;
      }
      imView.onTypingPulse(rec.pubkey, rec.screenName);
    });
  }

  async function maybeAutoReplyAway(targetPubkey, peerId) {
    // Need an away status + a non-empty away message.
    const id = currentIdentity();
    // Read live status from presence.
    const myStatus = (await import("../../buddies/presence.js")).getStatus();
    const myAwayMsg = (await import("../../buddies/presence.js")).getAwayMessage();
    if (myStatus !== "away") return;
    if (!myAwayMsg) return;
    if (ctx.autoRepliedThisSession.has(targetPubkey)) return;
    ctx.autoRepliedThisSession.add(targetPubkey);

    const actions = getLobbyActions();
    const msgId = newMsgId();
    const ts = Date.now();
    const body = { text: "[Auto-reply] " + myAwayMsg };
    const payload = { msgId, body, ts };
    const sig = await sign(payload, id.signingPrivateKey);
    try {
      await actions.sendIm({ ...payload, sig }, peerId);
    } catch {}
  }

  async function warnAction(pubkey) {
    const rec = getRecord(findPeerByPubkey(pubkey));
    const name = rec?.screenName || "this user";
    if (
      !(await confirmDialog(`Warn ${name}? This will publicly raise their warning level by 10%.`, {
        title: "Warn",
        okLabel: "Warn",
      }))
    )
      return;
    const ok = await issueWarn(pubkey);
    if (!ok) await alertDialog("You've already warned this user recently.");
    else buddyList.render();
  }

  async function blockAction(pubkey) {
    const rec = getRecord(findPeerByPubkey(pubkey));
    if (
      !(await confirmDialog(
        `Block ${rec?.screenName || "this user"}? Their messages will be hidden from your view.`,
        {
          title: "Block",
          okLabel: "Block",
        },
      ))
    )
      return;
    const { setBuddy } = await import("./storage.js");
    await setBuddy(pubkey, {
      screenName: rec?.screenName || "",
      addedTs: Date.now(),
      notes: "",
      blocked: true,
    });
    buddyList.render();
  }

  // ── One-time wiring on instance build ───────────────────────────────
  invite.setOnAccept(async ({ roomSlug, password }) => {
    await roomView.openFor(roomSlug, password);
  });

  joinChat.setOnJoin(async (slug, password) => {
    await roomView.openFor(slug, password);
  });

  buddyList.setCallbacks({
    onSignOff: handleSignOff,
    onOpenIm: (pubkey) => imView.openFor(pubkey),
    onOpenRoom: (slug) => roomView.openFor(slug),
    onOpenJoinChat: () => joinChat.open(),
    onOpenPrefs: () => prefs.open(),
    onOpenGetInfo: (pubkey) => getinfo.open(pubkey),
    onWarn: warnAction,
  });

  imView.setCallbacks({
    onWarn: warnAction,
    onBlock: blockAction,
    onGetInfo: (pubkey) => getinfo.open(pubkey),
  });

  roomView.setCallbacks({
    onOpenIm: (pubkey) => imView.openFor(pubkey),
    onOpenGetInfo: (pubkey) => getinfo.open(pubkey),
    onSendInvite: async (recipientPubkey) => {
      const slug = await promptDialog("Invite to which room? (e.g. cool-lounge)", {
        title: "Send invite",
        okLabel: "Next",
      });
      if (!slug) return;
      let password = null;
      if (!isInRoom(slug)) {
        password =
          (await promptDialog("Room password (if any):", {
            title: "Send invite",
            okLabel: "Send",
          })) || null;
      }
      const peerId = findPeerByPubkey(recipientPubkey);
      if (!peerId) {
        await alertDialog("Can't reach that user.");
        return;
      }
      const rec = getRecord(peerId);
      if (!rec?.ecdhPubkey) {
        await alertDialog("That user is missing encryption key.");
        return;
      }
      const id = currentIdentity();
      const inner = { roomSlug: slug, fromName: id.screenName, password, ts: Date.now() };
      const envelope = await encryptForPeer(inner, id.ecdhPrivateKey, rec.ecdhPubkey);
      const sig = await sign(envelope, id.signingPrivateKey);
      const actions = getLobbyActions();
      try {
        await actions.sendInvite({ ...envelope, sig }, peerId);
      } catch {}
    },
  });

  signon.setOnSignedOn(handleSignedOn);
  signon.setOnActionsReady((room) => {
    handleActionsReady(room);
    ctx.signedOnSetupDone = true;
  });

  // If the network service disconnects out from under us (user clicked
  // Disconnect in the tray, or a future feature dropped the link), tear
  // down the session and surface the sign-on view with a banner. Going
  // the other way (offline → online) doesn't auto-sign back on — the
  // user has to click Sign On again, which is symmetric with dial-up.
  networkState.on((next, prev) => {
    if (prev === undefined) return;
    if (prev === "online" && next !== "online" && ctx.signedOn) {
      handleSignOff({ reason: "Network disconnected. Sign on again to reconnect." });
    }
  });

  // Diagnostic dumper. Type __talkDiag() in DevTools to see live state.
  installDumper(() => ({
    signedOn: ctx.signedOn,
    myPubkey: currentIdentity()?.signingPubkey,
    myScreenName: currentIdentity()?.screenName,
    myStatus: getMyStatus(),
    rosterSize: rosterDump().length,
    roster: rosterDump().map((r) => ({
      pubkey: shortPub(r.pubkey),
      fullPubkey: r.pubkey,
      screenName: r.screenName,
      status: r.status,
      peerId: r.peerId,
      rooms: r.rooms,
      ts: r.ts,
    })),
    joinedRooms: listJoinedRooms(),
  }));

  return {
    show,
    hide,
    isVisible,
    mount,
    onQuit,
    openIm,
  };
}
