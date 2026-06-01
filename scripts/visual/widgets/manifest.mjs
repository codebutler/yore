// Widget pixel-parity manifest — RE-BASED TO V1 REALITY (audit-verdicts.json).
//
// Each WIDGETS entry is ONE widget that v1 genuinely renders. The 3 hallucinated
// catalog entries (app-bar, color-picker, date-picker) were DROPPED after the
// evidence audit (scripts/visual/widgets/audit-verdicts.json) found v1 has no
// render site for them. The remaining 51 are the audit's keep=true set:
//   - 39 matchTarget="pixel"      → v1 owns the look; diff the rendered pixels.
//   - 12 matchTarget="chrome-only" → wraps a browser/native surface (input[type],
//     <canvas>/<img>/<video>/<iframe>/<progress>, native select/checkbox, the
//     CodeMirror/contenteditable editors); only the chrome we own is comparable,
//     so the diff target is the box/typography/border, NOT the inner surface.
//
// The gallery agents render the SAME `sample` (props + content) in BOTH the v1
// gallery (using the resolved v1Source) and the v2 gallery (using v2File), in a
// fixed `size` box so v1 and v2 cells are identical dimensions → a clean diff.
//
//   { id, name, group, v1Source, v2File, sample, size, matchTarget }
//     id          — kebab id, the [data-widget="<id>"] cell key.
//     name        — catalog name.
//     group       — catalog group heading.
//     v1Source    — the CANONICAL v1 file(s) that render this widget on
//                   origin/main, as corrected by the evidence audit
//                   (audit-verdicts.json canonicalV1Source). "" only for the
//                   handful with literally no v1 render site (file-input).
//     v2File      — the v2 widget file (built or to-be-built by a gallery agent).
//     sample      — concrete representative render, the audit's recommendedSample
//                   translated into the {props/content} shape the galleries
//                   consume.
//     size        — fixed { w, h } capture box (px), so v1 + v2 cells match.
//     matchTarget — "pixel" | "chrome-only" (see header above).
//
// NONVISUAL lists the catalog widgets exempt from pixel-diff (no visible DOM of
// their own) — behavioral check only, no shot.

export const WIDGETS = [
  // ── Primitives (visual ones; layout primitives + non-visual handled below) ──
  {
    id: "input",
    name: "Input",
    group: "Primitives",
    // input[type=text] et al + textarea/select + ::placeholder + :focus + :disabled,
    // as rendered by markup in glyphs/surf/mail/calendar.
    v1Source: "css/base.css (input[type=text] et al + ::placeholder + :focus + :disabled, lines ~103-134)",
    v2File: "js/lib/pc-ui/primitives.ts (Input)",
    sample: { kind: "text", value: "Untitled", placeholder: "Enter name", width: 180 },
    size: { w: 220, h: 56 },
    matchTarget: "pixel",
  },
  {
    id: "textarea",
    name: "TextArea",
    group: "Primitives",
    // global textarea rule, applied to Cards "Notes…" / Calendar / Buzz / Butler.
    v1Source: "css/base.css (global textarea rule, lines ~115-134) — e.g. js/apps/cards/template.html:31",
    v2File: "js/lib/pc-ui/primitives.ts (TextArea)",
    sample: { rows: 3, value: "Line one\nLine two", placeholder: "Notes…", width: 200 },
    size: { w: 240, h: 90 },
    matchTarget: "pixel",
  },
  {
    id: "checkbox",
    name: "Checkbox",
    group: "Primitives",
    // native <input type=checkbox>; only the base.css accent-color + margin reset is ours.
    v1Source: 'css/base.css (input[type="checkbox"] accent-color + margin reset, lines ~181-195) — native element, Calendar/Buzz prefs',
    v2File: "js/lib/pc-ui/primitives.ts (Checkbox)",
    sample: { states: [{ checked: false }, { checked: true }, { checked: true, disabled: true }] },
    size: { w: 120, h: 56 },
    matchTarget: "chrome-only",
  },
  {
    id: "radio",
    name: "Radio",
    group: "Primitives",
    // custom base.css radio styling, rendered by Calendar recurrence-end group + saver settings.
    v1Source: 'css/base.css (input[type="radio"] custom styling, lines ~181-195) — js/apps/calendar/template.html:102-106',
    v2File: "js/lib/pc-ui/primitives.ts (Radio)",
    sample: { name: "g", options: [{ value: "a", checked: true }, { value: "b" }, { value: "c" }] },
    size: { w: 120, h: 56 },
    matchTarget: "pixel",
  },
  {
    id: "range",
    name: "Range",
    group: "Primitives",
    // custom 4px track + 10x14 accent thumb, rendered by cam/slide/amp.
    v1Source: "css/base.css (input[type=range] + ::*-thumb/track, lines ~196-251) — js/apps/cam/template.html:11, js/apps/slide/template.html:37",
    v2File: "js/lib/pc-ui/primitives.ts (Range)",
    sample: { value: 40, min: 0, max: 100, width: 180 },
    size: { w: 220, h: 56 },
    matchTarget: "pixel",
  },
  {
    id: "native-select",
    name: "NativeSelect",
    group: "Primitives",
    // native <select> styled by base.css; only the closed-box chrome is comparable.
    v1Source: "css/base.css (select rules ~116-137) — native <select> in js/apps/settings-screensaver/index.js:75",
    v2File: "js/lib/pc-ui/primitives.ts (NativeSelect)",
    sample: { value: "two", options: [{ value: "one", label: "One" }, { value: "two", label: "Two" }, { value: "three", label: "Three" }], width: 160 },
    size: { w: 200, h: 56 },
    matchTarget: "chrome-only",
  },
  {
    id: "file-input",
    name: "FileInput",
    group: "Primitives",
    // v1 has ZERO native <input type=file>; file selection goes through pickPath().
    // Only the v2 chrome we own (the styled trigger button) is comparable.
    v1Source: "", // no v1 counterpart — render only the v2 trigger Button chrome
    v2File: "js/lib/pc-ui/primitives.ts (FileInput)",
    sample: { triggerLabel: "Choose File…", accept: "image/*" },
    size: { w: 200, h: 56 },
    matchTarget: "chrome-only",
  },
  {
    id: "canvas",
    name: "Canvas",
    group: "Primitives",
    // native <canvas> (Clock/Paint/Amp/Doom/toy games); only the box/sizing chrome
    // is ours — the deterministic draw is identical in both galleries.
    v1Source: "", // native <canvas>; chrome = the box only (js/apps/clock/template.html:3 et al)
    v2File: "js/lib/pc-ui/primitives.ts (Canvas)",
    sample: { width: 120, height: 80, draw: "filled accent rect + diagonal line (deterministic)" },
    size: { w: 140, h: 100 },
    matchTarget: "chrome-only",
  },
  {
    id: "image",
    name: "Image",
    group: "Primitives",
    // native <img> (icon-glyph/quick-look/buzz/glyphs/slide/sheet/page); only the
    // sizing box we own is comparable, not the bitmap pixels.
    v1Source: "", // native <img>; chrome = the box only (js/icon-glyph.js:116 et al)
    v2File: "js/lib/pc-ui/primitives.ts (Image)",
    sample: { src: "img/icons/pixelarticons/folder.svg", width: 48, height: 48, alt: "folder" },
    size: { w: 80, h: 80 },
    matchTarget: "chrome-only",
  },

  // ── Foundation (4) ──
  {
    id: "label",
    name: "Label",
    group: "Foundation",
    // body typography baseline + anchor/link + tabular-nums values + dim hint +
    // bold internals headings + warn/error text idioms.
    v1Source: "css/base.css (html/body typography 26-30, anchors 454-466, tabular-nums 360) + app text idioms (internals headings, cb-folder-view/cb-share-status error/warn, hint spans)",
    v2File: "js/lib/pc-ui/widgets/label.ts",
    sample: {
      // one line per variant (default/muted/caption/heading/code/link/value/error), md size
      variants: ["default", "muted", "caption", "heading", "code", "link", "value", "error"],
      text: "Sample text",
    },
    size: { w: 200, h: 230 },
    matchTarget: "pixel",
  },
  {
    id: "button",
    name: "Button",
    group: "Foundation",
    // base `button {}` rule. NOTE: button[data-kind=primary|danger|ghost] and
    // [data-compact] (base.css ~271-302) are DEAD CSS — no markup sets them. v1's
    // real "primary" is .cb-dialog-btn.primary (css/cb-dialog.css:89); only the
    // DEFAULT base button has a true v1 render to pixel-match.
    v1Source: "css/base.css (base `button` rule + :hover/:active/:disabled, lines ~256-269). data-kind/data-compact variants are DEAD CSS; real primary = .cb-dialog-btn.primary (css/cb-dialog.css:89)",
    v2File: "js/lib/pc-ui/widgets/button.ts",
    sample: {
      // DEFAULT base button only — rest/hover/active/disabled. The other variants
      // have no v1 base.css render site (see v1Source note).
      variants: ["default"],
      states: ["rest", "hover", "active", "disabled"],
      label: "Button",
    },
    size: { w: 160, h: 320 },
    matchTarget: "pixel",
  },
  {
    id: "icon",
    name: "Icon",
    group: "Foundation",
    v1Source: "css/icons.css (.px-icon mask primitive + per-icon .px-<name> classes, img/icons/pixelarticons) + js/icon-glyph.js paintGlyph",
    v2File: "js/lib/pc-ui/widgets/icon.ts",
    sample: {
      // a row of representative glyphs at size 16
      names: ["px-folder", "px-file", "px-check", "px-close", "px-trash", "px-search"],
      size: 16,
    },
    size: { w: 200, h: 48 },
    matchTarget: "pixel",
  },
  {
    id: "tooltip",
    name: "Tooltip",
    group: "Foundation",
    // CORRECTED: the .cb-tooltip bubble rules live in css/cb-taskbar.css, NOT base.css.
    v1Source: "js/tooltip.js (behavior) + css/cb-taskbar.css:369-403 (.cb-tooltip bubble styling)",
    v2File: "js/lib/pc-ui/widgets/tooltip.ts",
    sample: { anchorLabel: "hover", tooltipText: "Tooltip text", forceVisible: true },
    size: { w: 180, h: 80 },
    matchTarget: "pixel",
  },

  // ── Form (7) — color-picker + date-picker DROPPED (hallucinations) ──
  {
    id: "text-field",
    name: "TextField",
    group: "Form",
    // default (bare input) + search variant (px-search glyph + input + px-close clear,
    // matching filer Find bar + viewer/glyphs/wire search bars).
    v1Source: "css/base.css (input[type=text]/search chrome, lines ~103-135) — search variant = js/apps/filer/find.js:53-63 (px-search glyph + input + clear)",
    v2File: "js/lib/pc-ui/widgets/text-field.ts",
    sample: {
      // default + search (with leading glyph) + clear button
      variants: ["default", "search"],
      value: "query",
      placeholder: "Find in document…",
      searchGlyph: "px-search",
      clearGlyph: "px-close",
      width: 180,
    },
    size: { w: 220, h: 90 },
    matchTarget: "pixel",
  },
  {
    id: "slider",
    name: "Slider",
    group: "Form",
    v1Source: "css/base.css (input[type=range] chrome, lines ~196-251) — js/apps/amp/template.html:31-33, cam/template.html:11, slide/template.html:37",
    v2File: "js/lib/pc-ui/widgets/slider.ts",
    sample: { value: 60, min: 0, max: 100, showValue: true, width: 160 },
    size: { w: 220, h: 56 },
    matchTarget: "pixel",
  },
  {
    id: "select",
    name: "Select",
    group: "Form",
    v1Source: "js/components/cb-select.js + css/base.css:142-179 (.cb-select styled button + ::after chevron-down glyph), popup via js/menu.js openMenu",
    v2File: "js/lib/pc-ui/widgets/select.ts",
    sample: { value: "two", options: [{ value: "one", label: "One" }, { value: "two", label: "Two" }, { value: "three", label: "Three" }], width: 160 },
    size: { w: 200, h: 56 },
    matchTarget: "pixel",
  },
  {
    id: "time-picker",
    name: "TimePicker",
    group: "Form",
    // native <input type=time> in the Calendar event editor; only the owned form
    // chrome is comparable (the UA spinner is browser-rendered).
    v1Source: "native (browser <input type=time>); only chrome = css/base.css:111 form-control reset — js/apps/calendar/template.html:46,49",
    v2File: "js/lib/pc-ui/widgets/time-picker.ts",
    sample: { value: "14:30", mode: "24h" },
    size: { w: 200, h: 80 },
    matchTarget: "chrome-only",
  },
  {
    id: "autocomplete",
    name: "Autocomplete",
    group: "Form",
    // CORRECTED: the Run dialog typeahead (renderSuggestions popup over .cb-run-input).
    v1Source: "js/run-dialog.js (renderSuggestions popup over .cb-run-input) + css/cb-run-dialog.css + css/cb-menu.css (.cb-context-menu styling reused)",
    v2File: "js/lib/pc-ui/widgets/autocomplete.ts",
    sample: {
      value: "ali",
      open: true,
      options: ["alice", "alicia", "alistair"],
      highlightedIndex: 0,
      width: 180,
    },
    size: { w: 220, h: 130 },
    matchTarget: "pixel",
  },
  {
    id: "token-field",
    name: "TokenField",
    group: "Form",
    // CORRECTED: Calendar event-editor attendee chips (NOT Mail compose, whose To:
    // is a single-recipient dropdown).
    v1Source: "js/apps/calendar/editor.js renderChips() + js/apps/calendar/template.html .cal-editor-attendee-chips + js/apps/calendar/style.css:605-628 (.cal-editor-attendee-chip pills)",
    v2File: "js/lib/pc-ui/widgets/token-field.ts",
    sample: { tokens: ["Alice", "bob@cb…"], placeholder: "+ Add invitee", width: 220 },
    size: { w: 260, h: 70 },
    matchTarget: "pixel",
  },
  {
    id: "form-field",
    name: "FormField",
    group: "Form",
    // ad-hoc inline: Run dialog field stack (hint + input + error) is the closest
    // label/helper+control+message analog; boot login is the label-above-control case.
    v1Source: "js/run-dialog.js:202-217 + css/cb-run-dialog.css:17-46 (.cb-run-hint helper + .cb-run-input + .cb-run-error) — also js/boot-session.js (.boot-field-label above input)",
    v2File: "js/lib/pc-ui/widgets/form-field.ts",
    sample: { label: "User name", helper: "Type an app name, VFS path, or URL.", inputValue: "guest", width: 200 },
    size: { w: 240, h: 100 },
    matchTarget: "pixel",
  },

  // ── Content (4) ──
  {
    id: "identicon",
    name: "Identicon",
    group: "Content",
    v1Source: "js/apps/buzz/identicon.js (identiconSvg/identiconImg — seeded 5x5 symmetric SVG); getinfo-view renders it at size 48",
    v2File: "js/lib/pc-ui/widgets/identicon.ts",
    sample: { seed: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2", size: 48 },
    size: { w: 80, h: 80 },
    matchTarget: "pixel",
  },
  {
    id: "badge",
    name: "Badge",
    group: "Content",
    // count pills (weave .console-badge/.weave-publish-badge, buzz .cb-buzz-warn-badge)
    // + notification dot (.cb-tray-dot).
    v1Source: "js/apps/weave/template.html (.console-badge / .weave-publish-badge count pills) + js/apps/weave/style.css:32,157 + css/cb-taskbar.css:274 (.cb-tray-dot notification dot)",
    v2File: "js/lib/pc-ui/widgets/badge.ts",
    sample: { modes: [{ count: 3 }, { count: 42 }, { dot: true }] },
    size: { w: 160, h: 60 },
    matchTarget: "pixel",
  },
  {
    id: "banner",
    name: "Banner",
    group: "Content",
    // readonly accent-tint strip (page/sheet/text) + info + red warning (server/buzz).
    v1Source: "js/apps/text/style.css:17 / js/apps/page/style.css:24 / js/apps/sheet/style.css:19 (.*-banner readonly strip) + js/apps/server/style.css:46,55 (.server-banner info + .server-banner-warn)",
    v2File: "js/lib/pc-ui/widgets/banner.ts",
    sample: {
      variants: ["readonly", "info", "warning"],
      text: "Read only — this file lives on another machine.",
    },
    size: { w: 260, h: 170 },
    matchTarget: "pixel",
  },
  {
    id: "chip",
    name: "Chip",
    group: "Content",
    // CORRECTED: calendar attendee tokens, NOT css/cb-window.css .filter-btn (dead CSS).
    v1Source: "js/apps/calendar/editor.js renderChips() + js/apps/calendar/style.css:610-624 (.cal-editor-attendee-chip token). NOT .filter-btn (dead CSS)",
    v2File: "js/lib/pc-ui/widgets/chip.ts",
    sample: { chips: [{ label: "Alice" }, { label: "Bob" }, { label: "Carol" }] },
    size: { w: 240, h: 50 },
    matchTarget: "pixel",
  },

  // ── Layout / chrome (7) — app-bar DROPPED (hallucination) ──
  {
    id: "card",
    name: "Card",
    group: "Layout / chrome",
    // .cb-panel/.cb-panel-title utility, rendered by Internals perf + VFS Storage panels.
    v1Source: "css/base.css:322-343 (.cb-panel / .cb-panel-title) — js/apps/internals/index.js perf panels + VFS Storage-usage panel",
    v2File: "js/lib/pc-ui/widgets/card.ts",
    sample: { title: "Storage usage", body: "VFS footprint\n12.4 MB / 50 MB" },
    size: { w: 240, h: 120 },
    matchTarget: "pixel",
  },
  {
    id: "expander",
    name: "Expander",
    group: "Layout / chrome",
    // buzz buddy-list cb-buzz-group (chevron-twisty header + count, toggles .collapsed).
    v1Source: "js/apps/buzz/template.html:41-51 + js/apps/buzz/style.css:250-251 (cb-buzz-group disclosure section); native <details> in calendar/wire",
    v2File: "js/lib/pc-ui/widgets/expander.ts",
    sample: { title: "Online Now", expanded: true, body: "3 buddies online" },
    size: { w: 240, h: 110 },
    matchTarget: "pixel",
  },
  {
    id: "splitter",
    name: "Splitter",
    group: "Layout / chrome",
    // js/splitter.js (wireSplitter); cleanest render = Mail .mail-splitter-v/-h.
    v1Source: "js/splitter.js (wireSplitter) + js/apps/mail/template.html:26,32 + js/apps/mail/style.css:100-118 (.mail-splitter-v/-h)",
    v2File: "js/lib/pc-ui/widgets/splitter.ts",
    sample: { orientation: "vertical", leftLabel: "Sidebar", rightLabel: "Content" },
    size: { w: 240, h: 120 },
    matchTarget: "pixel",
  },
  {
    id: "divider",
    name: "Divider",
    group: "Layout / chrome",
    // CORRECTED: the menu separator (.cb-context-menu-separator) + mail hr, NOT the
    // dead #content h2::before dashed rule. v1 only renders horizontal 1px rules.
    v1Source: "css/cb-menu.css:114-118 (.cb-context-menu-separator 1px accent rule) + js/apps/mail/style.css:212-216 (.mail-preview-rule <hr>). NOT base.css #content h2 (dead)",
    v2File: "js/lib/pc-ui/widgets/divider.ts",
    sample: { orientation: "horizontal" },
    size: { w: 200, h: 80 },
    matchTarget: "pixel",
  },
  {
    id: "sidebar",
    name: "Sidebar",
    group: "Layout / chrome",
    v1Source: "js/components/cb-sidebar.js + css/cb-sidebar.css (rendered by Glyphs/Server/Surf templates)",
    v2File: "js/lib/pc-ui/widgets/sidebar.ts",
    sample: {
      sections: [
        { header: "Places", items: [{ value: "home", label: "Home", active: true }, { value: "docs", label: "Documents" }] },
        { header: "Network", items: [{ value: "shared", label: "Shared" }] },
      ],
    },
    size: { w: 180, h: 200 },
    matchTarget: "pixel",
  },
  {
    id: "toolbar",
    name: "Toolbar",
    group: "Layout / chrome",
    v1Source: "js/components/cb-toolbar.js + css/cb-window.css:480-495 (cb-toolbar container strip) + css/base.css:684-718 (.cb-toolbar-btn / cb-toolbar>button chrome)",
    v2File: "js/lib/pc-ui/widgets/toolbar.ts",
    sample: { buttons: [{ glyph: "px-folder", label: "New" }, { glyph: "px-trash", label: "Delete" }, { glyph: "px-search", label: "Find" }] },
    size: { w: 260, h: 56 },
    matchTarget: "pixel",
  },
  {
    id: "statusbar",
    name: "Statusbar",
    group: "Layout / chrome",
    v1Source: "css/cb-window.css:580-611 (cb-statusbar: 26px min-height, 4px 10px padding, VT323/14, accent-tinted bg, top border) + js/components/cb-window.js:989 (element def)",
    v2File: "js/lib/pc-ui/widgets/statusbar.ts",
    sample: { text: "12 items", width: 220 },
    size: { w: 240, h: 40 },
    matchTarget: "pixel",
  },

  // ── Navigation / selection (8) ──
  {
    id: "tabs",
    name: "Tabs",
    group: "Navigation / selection",
    v1Source: "js/components/cb-tabs.js + css/cb-tabs.css (default variant, rendered by Wire/Tasks/Calendar/Viewer/Weave)",
    v2File: "js/lib/pc-ui/widgets/tabs.ts",
    sample: { tabs: [{ value: "a", label: "Inbox", active: true }, { value: "b", label: "Sent" }, { value: "c", label: "Drafts" }] },
    size: { w: 260, h: 48 },
    matchTarget: "pixel",
  },
  {
    id: "menu",
    name: "Menu",
    group: "Navigation / selection",
    v1Source: "js/menu.js (openMenu — stamps .cb-context-menu into document.body) + css/cb-menu.css (.cb-context-menu / -item / -separator / -header / -icon / -label / -arrow)",
    v2File: "js/lib/pc-ui/widgets/menu.ts",
    sample: {
      items: [
        { label: "New", accel: "Ctrl+N" },
        { label: "Open…", accel: "Ctrl+O" },
        { separator: true },
        { label: "Quit", accel: "Ctrl+Q" },
      ],
    },
    size: { w: 200, h: 140 },
    matchTarget: "pixel",
  },
  {
    id: "context-menu",
    name: "ContextMenu",
    group: "Navigation / selection",
    // sample mirrors Filer's openFileMenu (js/icon-menu.js:184) verbatim.
    v1Source: "js/menu.js (openMenuInternal) + js/context-menu.js (openContextMenu shim) + css/cb-menu.css — Filer file menu js/icon-menu.js:184",
    v2File: "js/lib/pc-ui/widgets/context-menu.ts",
    sample: {
      items: [
        { label: "Open" },
        { label: "Quick Look" },
        { separator: true },
        { label: "Rename" },
        { label: "Move to Trash" },
      ],
    },
    size: { w: 200, h: 140 },
    matchTarget: "pixel",
  },
  {
    id: "popover",
    name: "Popover",
    group: "Navigation / selection",
    // CORRECTED: Buzz's openPopover primitive (a plain bordered panel — NO arrow tail),
    // NOT css/cb-menu.css / cb-dialog.css.
    v1Source: "js/apps/buzz/popover.js + js/apps/buzz/popover-styles.css:39 (.cb-buzz-smiley-popover panel chrome — bordered, box-shadow, NO arrow)",
    v2File: "js/lib/pc-ui/widgets/popover.ts",
    sample: { open: true, placement: "above", arrow: false, body: "Popover body content." },
    size: { w: 220, h: 120 },
    matchTarget: "pixel",
  },
  {
    id: "list-tile",
    name: "ListTile",
    group: "Navigation / selection",
    // CORRECTED: v1 (and the v2 widget) is icon + label ONLY — no subtitle/trailing
    // baked into the tile (size/date are separate cb-table columns).
    v1Source: "js/folder-view.js (buildTile grid cell + list-view Name cell) + css/cb-folder-view.css (.cb-folder-view-tile/-name/-list-name); behaviors via js/icon-tile.js",
    v2File: "js/lib/pc-ui/widgets/list-tile.ts",
    sample: { layout: "grid", icon: "px-file", label: "report.txt", selected: false, width: 80 },
    size: { w: 260, h: 56 },
    matchTarget: "pixel",
  },
  {
    id: "list-view",
    name: "ListView",
    group: "Navigation / selection",
    v1Source: "js/folder-view.js (buildListBody list mode) + css/cb-folder-view.css (.cb-folder-view-list-* layout) + js/icon-tile.js — Filer/file-picker list mode",
    v2File: "js/lib/pc-ui-dom/widgets/list-view.ts",
    sample: {
      layout: "list",
      rows: [
        { glyph: "px-folder", title: "Documents" },
        { glyph: "px-folder", title: "Pictures" },
        { glyph: "px-file", title: "notes.txt", selected: true },
      ],
      width: 220,
    },
    size: { w: 240, h: 140 },
    matchTarget: "pixel",
  },
  {
    id: "virtual-grid",
    name: "VirtualGrid",
    group: "Navigation / selection",
    v1Source: "css/cb-folder-view.css:55-79 (.cb-folder-view-grid / .cb-folder-view-tile / .cb-folder-view-name) + js/folder-view.js (buildIconBody/buildTile) — Filer default view + file picker",
    v2File: "js/lib/pc-ui-dom/widgets/list-view.ts (grid mode)",
    sample: {
      layout: "grid",
      cellW: 72,
      cellH: 72,
      tiles: [
        { glyph: "px-folder", title: "Apps" },
        { glyph: "px-folder", title: "Home", selected: true },
        { glyph: "px-folder", title: "Network" },
        { glyph: "px-folder", title: "System" },
      ],
    },
    size: { w: 240, h: 180 },
    matchTarget: "pixel",
  },
  {
    id: "tree",
    name: "Tree",
    group: "Navigation / selection",
    v1Source: "js/components/cb-tree.js + css/cb-tree.css — rendered by Filer sidebar/Internals/Server/Viewer/Weave",
    v2File: "js/lib/pc-ui/widgets/tree.ts",
    sample: {
      // VFS-style hierarchy mirroring the Filer sidebar: PC > Home > {Documents(sel), Pictures}, Network > Shared
      nodes: [
        { id: "/", label: "PC", icon: "px-computer", expanded: true, children: [
          { id: "home", label: "Home", icon: "px-home", expanded: true, children: [
            { id: "docs", label: "Documents", selected: true },
            { id: "pics", label: "Pictures" },
          ] },
          { id: "net", label: "Network", icon: "px-network", children: [{ id: "shared", label: "Shared" }] },
        ] },
      ],
    },
    size: { w: 220, h: 130 },
    matchTarget: "pixel",
  },

  // ── Data (4) ──
  {
    id: "table",
    name: "Table",
    group: "Data",
    v1Source: "js/components/cb-table.js + css/cb-table.css — rendered by Mail/Wire/Internals + Filer list view",
    v2File: "js/lib/pc-ui-dom/widgets/table.ts",
    sample: {
      columns: [{ id: "name", header: "Name" }, { id: "size", header: "Size", align: "right" }],
      rows: [
        { name: "report.txt", size: "12 KB" },
        { name: "photo.png", size: "1.2 MB" },
        { name: "notes.md", size: "3 KB" },
      ],
      sortCol: "name",
      sortDir: "asc",
      width: 260,
    },
    size: { w: 300, h: 140 },
    matchTarget: "pixel",
  },
  {
    id: "spreadsheet",
    name: "Spreadsheet",
    group: "Data",
    // CORRECTED: the Sheet app editable grid (.sheet-grid / .sheet-cell / .active),
    // NOT css/cb-table.css (a different, read-only widget).
    v1Source: "js/apps/sheet/template.html + js/apps/sheet/index.js (grid build) + js/apps/sheet/style.css:103-205 (.sheet-grid / .sheet-cell / td.sheet-cell.active). NOT cb-table.css",
    v2File: "js/lib/pc-ui/widgets/spreadsheet.ts",
    sample: {
      cols: ["A", "B", "C"],
      rowCount: 3,
      cells: { A1: "Item", B1: "Qty", A2: "Apples", B2: "5" },
      activeCell: "A2",
    },
    size: { w: 280, h: 140 },
    matchTarget: "pixel",
  },
  {
    id: "empty",
    name: "Empty",
    group: "Data",
    v1Source: "js/components/cb-empty.js + css/cb-empty.css — Mail/Tasks/Viewer/Wire templates + Glyphs/Internals",
    v2File: "js/lib/pc-ui/widgets/empty.ts",
    sample: { text: "No messages yet", size: "md" },
    size: { w: 240, h: 80 },
    matchTarget: "pixel",
  },
  {
    id: "progress",
    name: "Progress",
    group: "Data",
    // native <progress> styled by base.css; determinate (wire) + indeterminate hatch
    // (viewer). v1 is always 8px — the "thin" variant has no v1 basis, dropped.
    v1Source: "css/base.css:378-403 (progress + ::-webkit/-moz-progress-*) — js/apps/viewer/template.html:65 (indeterminate) + js/apps/wire/template.html:78 (determinate)",
    v2File: "js/lib/pc-ui/widgets/progress.ts",
    sample: {
      variants: [
        { variant: "default", value: 0.6 },
        { variant: "indeterminate" },
      ],
      width: 180,
    },
    size: { w: 220, h: 110 },
    matchTarget: "chrome-only",
  },

  // ── Window / app root (visual: Window, DocumentWindow, Dialog) ──
  {
    id: "window",
    name: "Window",
    group: "Window / app root",
    v1Source: "js/components/cb-window.js + css/cb-window.css (titlebar + body + resize chrome)",
    v2File: "js/lib/pc-ui-dom/widgets/window.ts",
    sample: { title: "Untitled", width: 240, height: 140, body: "Window body content." },
    size: { w: 280, h: 180 },
    matchTarget: "pixel",
  },
  {
    id: "document-window",
    name: "DocumentWindow",
    group: "Window / app root",
    v1Source: "js/components/cb-window.js (document-mode titlebar stamping) + css/cb-window.css (.cb-title-icon/.cb-title-label/.cb-title-chevron + cb-window[data-dirty] close tint) + js/app-mount.js (document attr wiring)",
    v2File: "js/lib/pc-ui/widgets/document-window.ts",
    sample: { fileIcon: "px-file-text", title: "Draft", dirty: true, width: 240, height: 140, body: "Document body." },
    size: { w: 280, h: 180 },
    matchTarget: "pixel",
  },
  {
    id: "dialog",
    name: "Dialog",
    group: "Window / app root",
    // NOTE: v1's affirmative button is .cb-dialog-btn.primary — there is NO .danger
    // variant in cb-dialog.css, so render the primary look for the affirmative action.
    v1Source: "js/dialog.js (openDialog → alertDialog/confirmDialog/customDialog/promptDialog) + css/cb-dialog.css (cb-window.cb-dialog, .cb-dialog-body, .cb-dialog-buttons, .cb-dialog-btn[.primary])",
    v2File: "js/lib/pc-ui/widgets/dialog.ts",
    sample: {
      title: "Delete key",
      message: 'Delete key "foo"? This cannot be undone.',
      buttons: [{ label: "Cancel" }, { label: "Delete", kind: "primary" }],
    },
    size: { w: 300, h: 160 },
    matchTarget: "pixel",
  },

  // ── Media (visual: Img) ──
  {
    id: "img",
    name: "Img",
    group: "Media",
    // native <img> with object-fit (Quick Look/Glyphs/Buzz/clipart/Flick); only the
    // sizing/fit chrome is comparable, not the bitmap pixels.
    v1Source: "", // native <img> object-fit (js/quick-look.js:268 + css/base.css:496,507) — box/fit chrome only
    v2File: "js/lib/pc-ui/widgets/img.ts",
    sample: { src: "img/icons/pixelarticons/image.svg", fit: "contain", width: 64, height: 64 },
    size: { w: 100, h: 100 },
    matchTarget: "chrome-only",
  },

  // ── DOM-only (visual chrome only: RichTextEditor, CodeEditor, Video, Webview) ──
  {
    id: "rich-text-editor",
    name: "RichTextEditor",
    group: "DOM-only",
    // CORRECTED: native contenteditable + execCommand (#write-editor), NOT ProseMirror.
    v1Source: "js/apps/page/template.html:59 (#write-editor contenteditable surface) + js/apps/page/style.css:74-100 (.write-editor chrome). NOT ProseMirror",
    v2File: "js/lib/pc-ui-dom/widgets/rich-text-editor.ts",
    sample: { content: "Editable text.", width: 220, height: 90, note: "capture editor surface chrome only (serif font, padding, placeholder, read-only tint)" },
    size: { w: 260, h: 130 },
    matchTarget: "chrome-only",
  },
  {
    id: "code-editor",
    name: "CodeEditor",
    group: "DOM-only",
    // thin chrome wrapper over a vendored CodeMirror 6 EditorView; only the
    // baseTheme/container is ours (Geist Mono 13px, padding, caret/selection).
    v1Source: "js/code-editor.js (createCodeEditor + baseTheme) — chrome around vendored CodeMirror 6 (vendor/codemirror/codemirror.mjs)",
    v2File: "js/lib/pc-ui-dom/widgets/code-editor.ts",
    sample: { content: "const x = 1;\nconsole.log(x);", width: 220, height: 90, note: "capture editor surface chrome only (baseTheme typography/container)" },
    size: { w: 260, h: 130 },
    matchTarget: "chrome-only",
  },
  {
    id: "video",
    name: "Video",
    group: "DOM-only",
    // CORRECTED: v1's real chrome is Flick's stage(#000) + a SEPARATE bg-button
    // transport row BELOW the stage (bordered button + cb-seek slider + text
    // progress) — NOT an accent overlay bar.
    v1Source: "js/apps/flick/video-backend.js:14 (<video class=flick-video>) + js/apps/flick/template.html + style.css:28 (.flick-stage #000 + .flick-transport bg-button row below the stage)",
    v2File: "js/lib/pc-ui-dom/widgets/video.ts",
    sample: { width: 200, height: 120, poster: "black frame", note: "capture box + transport row chrome only (Flick stage #000 + bg-button transport below)" },
    size: { w: 240, h: 160 },
    matchTarget: "chrome-only",
  },
  {
    id: "webview",
    name: "Webview",
    group: "DOM-only",
    // native sandboxed <iframe> (Surf/Text-preview/Weave/Quick-Look); only the
    // bordered frame box we own is comparable.
    v1Source: "native <iframe> — js/apps/surf/template.html:19 + style.css:112 (.browser-frame border:0 on --bg-window), js/apps/text/template.html:8, js/quick-look.js:300",
    v2File: "js/lib/pc-ui-dom/widgets/webview.ts",
    sample: { width: 200, height: 120, note: "capture bordered frame chrome only" },
    size: { w: 240, h: 160 },
    matchTarget: "chrome-only",
  },
];

// Non-visual widgets: no visible DOM of their own → behavioral check only, no shot.
// Listed here for completeness / catalog coverage. AppRoot is a context/scope
// wrapper that renders no chrome of its own (its child Window IS the visual).
export const NONVISUAL = [
  { id: "audio", name: "Audio", group: "Media", v1Source: "", v2File: "js/lib/pc-ui/widgets/audio.ts", reason: "invisible — wraps pc-os/audio lifecycle, emits no DOM" },
  { id: "transition", name: "Transition", group: "Effects", v1Source: "", v2File: "js/lib/pc-ui/widgets/transition.ts", reason: "enter/exit animation wrapper — side effect, no own DOM" },
  { id: "tray-icon", name: "TrayIcon", group: "Effects", v1Source: "js/taskbar/tray.js", v2File: "js/lib/pc-ui/widgets/tray-icon.ts", reason: "registers a tray chip painted by the system taskbar; no DOM inside parent" },
  { id: "keyboard-shortcut", name: "KeyboardShortcut", group: "Effects", v1Source: "js/keyboard.js", v2File: "js/lib/pc-ui/widgets/keyboard-shortcut.ts", reason: "declarative pc-os/keyboard binding; no DOM" },
  { id: "app-root", name: "AppRoot", group: "Window / app root", v1Source: "", v2File: "js/lib/pc-ui/widgets/app-root.ts", reason: "context/theme-scope wrapper; renders no chrome of its own" },
  // Layout primitives — pure flex/grid Box variants, no distinct chrome to diff.
  { id: "box", name: "Box", group: "Primitives", v1Source: "", v2File: "js/lib/pc-ui/primitives.ts (Box)", reason: "bare flex container — no intrinsic visual" },
  { id: "text", name: "Text", group: "Primitives", v1Source: "", v2File: "js/lib/pc-ui/primitives.ts (Text)", reason: "inline text node — covered by Label" },
  { id: "vstack", name: "VStack", group: "Layout", v1Source: "", v2File: "js/lib/pc-ui/widgets/stack.ts", reason: "flex-column Box variant — no intrinsic visual" },
  { id: "hstack", name: "HStack", group: "Layout", v1Source: "", v2File: "js/lib/pc-ui/widgets/stack.ts", reason: "flex-row Box variant — no intrinsic visual" },
  { id: "grid", name: "Grid", group: "Layout", v1Source: "", v2File: "js/lib/pc-ui/widgets/stack.ts", reason: "grid Box variant — no intrinsic visual" },
];
