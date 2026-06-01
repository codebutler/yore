// Widget pixel-parity manifest — the master list from the v2 spec catalog
// (docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md §"Widget catalog").
//
// Each WIDGETS entry is ONE visually-rendered widget. The gallery agents render
// the SAME `sample` (props + content) in BOTH the v1 gallery (using the resolved
// v1Source) and the v2 gallery (using v2File), in a fixed `size` box so v1 and v2
// cells are identical dimensions → a clean pixel diff.
//
//   { id, name, group, v1Source, v2File, sample, size }
//     id       — kebab id, the [data-widget="<id>"] cell key.
//     name     — catalog name.
//     group    — catalog group heading.
//     v1Source — the v1 file(s) that render this widget on origin/main (resolved
//                by reading the v1 tree). "" when v1 has no direct component and
//                the look comes from a primitive/native element (see note).
//     v2File   — the v2 widget file (built or to-be-built by a gallery agent).
//     sample   — concrete representative render, described as data the gallery
//                agents implement identically in v1 and v2.
//     size     — fixed { w, h } capture box (px), so v1 + v2 cells match exactly.
//
// NONVISUAL lists the catalog widgets exempt from pixel-diff (no visible DOM of
// their own) — behavioral check only, no shot.
//
// v1 source resolution notes (from reading css/base.css, css/icons.css,
// css/cb-window.css, js/components/*, js/icon-tile.js, js/menu.js,
// js/dialog.js, js/context-menu.js, js/splitter.js, js/apps/buzz/identicon.js):
//   - Primitive form controls (Input/TextArea/Checkbox/Radio/Range/NativeSelect)
//     and Button/Label are styled element selectors in css/base.css; there is no
//     web component — the gallery renders the native element with the v1 markup.
//   - Icon: css/icons.css px-* mask classes (img/icons/pixelarticons set).
//   - Statusbar/Toolbar-chip(filter-btn)/progress: css/cb-window.css + css/base.css.
//   - Sidebar/Tabs/Table/Tree/Empty: their cb-* web components in js/components/.
//   - ListTile: v1 renders tiles via app markup wired by js/icon-tile.js (behaviors),
//     styled by css/cb-folder-view.css; the tile box itself is ad-hoc per app.
//   - Menu/ContextMenu/Dialog/Popover: js/menu.js + css/cb-menu.css,
//     js/context-menu.js, js/dialog.js + css/cb-dialog.css.
//   - Splitter: js/splitter.js (wireSplitter behaviors) + per-app divider markup.
//   - Identicon: js/apps/buzz/identicon.js (identiconSvg/identiconImg).
//   - Badge / Banner / Chip / Card / Expander / Divider / DatePicker / TimePicker /
//     ColorPicker / Autocomplete / TokenField / AppBar / Slider / Select / TextField:
//     v1 has NO dedicated component — built ad-hoc in apps from base.css form
//     aesthetic; v1Source points at the closest shared CSS the look derives from.

export const WIDGETS = [
  // ── Primitives (visual ones; layout primitives + non-visual handled below) ──
  {
    id: "input",
    name: "Input",
    group: "Primitives",
    v1Source: 'css/base.css (input[type="text"] et al, lines ~103-134)',
    v2File: "js/lib/pc-ui/primitives.ts (Input)",
    sample: { kind: "text", value: "Untitled", placeholder: "Enter name", width: 180 },
    size: { w: 220, h: 56 },
  },
  {
    id: "textarea",
    name: "TextArea",
    group: "Primitives",
    v1Source: "css/base.css (textarea, lines ~115-134)",
    v2File: "js/lib/pc-ui/primitives.ts (TextArea)",
    sample: { rows: 3, value: "Line one\nLine two", placeholder: "Notes…", width: 200 },
    size: { w: 240, h: 90 },
  },
  {
    id: "checkbox",
    name: "Checkbox",
    group: "Primitives",
    v1Source: 'css/base.css (input[type="checkbox"], lines ~181-195)',
    v2File: "js/lib/pc-ui/primitives.ts (Checkbox)",
    sample: { states: [{ checked: false }, { checked: true }, { checked: true, disabled: true }] },
    size: { w: 120, h: 56 },
  },
  {
    id: "radio",
    name: "Radio",
    group: "Primitives",
    v1Source: 'css/base.css (input[type="radio"], lines ~181-195)',
    v2File: "js/lib/pc-ui/primitives.ts (Radio)",
    sample: { name: "g", options: [{ value: "a", checked: true }, { value: "b" }, { value: "c" }] },
    size: { w: 120, h: 56 },
  },
  {
    id: "range",
    name: "Range",
    group: "Primitives",
    v1Source: 'css/base.css (input[type="range"] + ::*-thumb/track, lines ~196-251)',
    v2File: "js/lib/pc-ui/primitives.ts (Range)",
    sample: { value: 40, min: 0, max: 100, width: 180 },
    size: { w: 220, h: 56 },
  },
  {
    id: "native-select",
    name: "NativeSelect",
    group: "Primitives",
    v1Source: "css/base.css (select, lines ~103-134) + js/components/cb-select.js (styled custom variant)",
    v2File: "js/lib/pc-ui/primitives.ts (NativeSelect)",
    sample: { value: "two", options: [{ value: "one", label: "One" }, { value: "two", label: "Two" }, { value: "three", label: "Three" }], width: 160 },
    size: { w: 200, h: 56 },
  },
  {
    id: "file-input",
    name: "FileInput",
    group: "Primitives",
    v1Source: "", // native <input type=file>, hidden + triggered via a button; chrome is the trigger Button
    v2File: "js/lib/pc-ui/primitives.ts (FileInput)",
    sample: { triggerLabel: "Choose File…", accept: "image/*" },
    size: { w: 200, h: 56 },
  },
  {
    id: "canvas",
    name: "Canvas",
    group: "Primitives",
    v1Source: "", // native <canvas>; the chrome we own is the box; inner draw out of scope
    v2File: "js/lib/pc-ui/primitives.ts (Canvas)",
    sample: { width: 120, height: 80, draw: "filled accent rect + diagonal line (deterministic)" },
    size: { w: 140, h: 100 },
  },
  {
    id: "image",
    name: "Image",
    group: "Primitives",
    v1Source: "", // native <img>; mask-able glyph image
    v2File: "js/lib/pc-ui/primitives.ts (Image)",
    sample: { src: "img/icons/pixelarticons/folder.svg", width: 48, height: 48, alt: "folder" },
    size: { w: 80, h: 80 },
  },

  // ── Foundation (4) ──
  {
    id: "label",
    name: "Label",
    group: "Foundation",
    v1Source: "css/base.css (typography defaults: html/body font, .cb-* text utilities)",
    v2File: "js/lib/pc-ui/widgets/label.ts",
    sample: {
      // one line per variant (default/muted/caption/heading/code/link/value/error), md size
      variants: ["default", "muted", "caption", "heading", "code", "link", "value", "error"],
      text: "Sample text",
    },
    size: { w: 200, h: 230 },
  },
  {
    id: "button",
    name: "Button",
    group: "Foundation",
    v1Source: "css/base.css (button + button[data-kind=primary|danger|ghost], data-compact, .cb-actions; lines ~256-318)",
    v2File: "js/lib/pc-ui/widgets/button.ts",
    sample: {
      // 9 variants × a label, stacked one per row
      variants: ["default", "primary", "subtle", "ghost", "link", "toolbar", "mini", "iconOnly", "help"],
      label: "Button",
      iconOnlyGlyph: "px-check",
      helpGlyph: "?",
    },
    size: { w: 160, h: 320 },
  },
  {
    id: "icon",
    name: "Icon",
    group: "Foundation",
    v1Source: "css/icons.css (px-* mask classes, img/icons/pixelarticons)",
    v2File: "js/lib/pc-ui/widgets/icon.ts",
    sample: {
      // a row of representative glyphs at size 16
      names: ["px-folder", "px-file", "px-check", "px-close", "px-trash", "px-search"],
      size: 16,
    },
    size: { w: 200, h: 48 },
  },
  {
    id: "tooltip",
    name: "Tooltip",
    group: "Foundation",
    v1Source: "js/tooltip.js + css/base.css (.tooltip bubble styling)",
    v2File: "js/lib/pc-ui/widgets/tooltip.ts",
    sample: { anchorLabel: "hover", tooltipText: "Tooltip text", forceVisible: true },
    size: { w: 180, h: 80 },
  },

  // ── Form (9) ──
  {
    id: "text-field",
    name: "TextField",
    group: "Form",
    v1Source: 'css/base.css (input[type=text] chrome) + css/cb-path-bar.css / cb-file-picker.css (in-app bordered fields)',
    v2File: "js/lib/pc-ui/widgets/text-field.ts",
    sample: {
      // default + search (with leading glyph) + clear button
      variants: ["default", "search"],
      value: "query",
      placeholder: "Search…",
      searchGlyph: "px-search",
      clearGlyph: "px-close",
      width: 180,
    },
    size: { w: 220, h: 90 },
  },
  {
    id: "slider",
    name: "Slider",
    group: "Form",
    v1Source: 'css/base.css (input[type=range] chrome, lines ~196-251)',
    v2File: "js/lib/pc-ui/widgets/slider.ts",
    sample: { value: 60, min: 0, max: 100, showValue: true, width: 160 },
    size: { w: 220, h: 56 },
  },
  {
    id: "select",
    name: "Select",
    group: "Form",
    v1Source: "js/components/cb-select.js + css/base.css (.cb-select button + menu via openMenu)",
    v2File: "js/lib/pc-ui/widgets/select.ts",
    sample: { value: "two", options: [{ value: "one", label: "One" }, { value: "two", label: "Two" }, { value: "three", label: "Three" }], width: 160 },
    size: { w: 200, h: 56 },
  },
  {
    id: "color-picker",
    name: "ColorPicker",
    group: "Form",
    v1Source: "", // v1 has no custom color picker — match base.css form aesthetic; capture the swatch + hex field chrome
    v2File: "js/lib/pc-ui/widgets/color-picker.ts",
    sample: { value: "#5b8def", showHexField: true, swatchSize: 24 },
    size: { w: 240, h: 200 },
  },
  {
    id: "date-picker",
    name: "DatePicker",
    group: "Form",
    v1Source: "js/apps/calendar/* month grid markup + css/base.css (closest in-app calendar grid)",
    v2File: "js/lib/pc-ui/widgets/date-picker.ts",
    sample: { month: "2003-06", selected: "2003-06-15" },
    size: { w: 240, h: 240 },
  },
  {
    id: "time-picker",
    name: "TimePicker",
    group: "Form",
    v1Source: "", // v1 has no custom time picker — base.css form aesthetic
    v2File: "js/lib/pc-ui/widgets/time-picker.ts",
    sample: { value: "14:30", mode: "24h" },
    size: { w: 200, h: 80 },
  },
  {
    id: "autocomplete",
    name: "Autocomplete",
    group: "Form",
    v1Source: "css/base.css (input chrome) + css/cb-menu.css (the popover-anchored filtered list reuses menu styling)",
    v2File: "js/lib/pc-ui/widgets/autocomplete.ts",
    sample: {
      value: "ali",
      open: true,
      options: ["alice", "alicia", "alistair"],
      highlightedIndex: 0,
      width: 180,
    },
    size: { w: 220, h: 130 },
  },
  {
    id: "token-field",
    name: "TokenField",
    group: "Form",
    v1Source: "js/apps/mail/compose.js recipient field markup + base.css form aesthetic (closest in-app token row)",
    v2File: "js/lib/pc-ui/widgets/token-field.ts",
    sample: { tokens: ["alice@cb", "bob@cb"], placeholder: "Add recipient…", width: 220 },
    size: { w: 260, h: 70 },
  },
  {
    id: "form-field",
    name: "FormField",
    group: "Form",
    v1Source: "css/base.css (label + input layout; .cb-actions / form-row spacing)",
    v2File: "js/lib/pc-ui/widgets/form-field.ts",
    sample: { label: "Screen name", helper: "Shown to your buddies.", inputValue: "guest", width: 200 },
    size: { w: 240, h: 100 },
  },

  // ── Content (4) ──
  {
    id: "identicon",
    name: "Identicon",
    group: "Content",
    v1Source: "js/apps/buzz/identicon.js (identiconSvg/identiconImg — seeded geometric pattern)",
    v2File: "js/lib/pc-ui/widgets/identicon.ts",
    sample: { seed: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2", size: 48 },
    size: { w: 80, h: 80 },
  },
  {
    id: "badge",
    name: "Badge",
    group: "Content",
    v1Source: "", // ad-hoc count/dot badge in v1 apps (Mail unread, tray); no shared component — match accent-pill look from cb-share-status.css / base.css
    v2File: "js/lib/pc-ui/widgets/badge.ts",
    sample: { modes: [{ count: 3 }, { count: 42 }, { dot: true }] },
    size: { w: 160, h: 60 },
  },
  {
    id: "banner",
    name: "Banner",
    group: "Content",
    v1Source: "css/cb-share-status.css (read-only banner) + base.css accent tints (info/warning); ad-hoc in apps",
    v2File: "js/lib/pc-ui/widgets/banner.ts",
    sample: {
      variants: ["readonly", "unsaved", "info", "warning"],
      text: "This document is read-only.",
    },
    size: { w: 260, h: 170 },
  },
  {
    id: "chip",
    name: "Chip",
    group: "Content",
    v1Source: "css/cb-window.css (.filter-btn + .filter-btn.active, lines ~501-523) — the v1 tag/filter pill",
    v2File: "js/lib/pc-ui/widgets/chip.ts",
    sample: { chips: [{ label: "All", active: true }, { label: "Unread" }, { label: "Flagged" }] },
    size: { w: 240, h: 50 },
  },

  // ── Layout / chrome (8) ──
  {
    id: "card",
    name: "Card",
    group: "Layout / chrome",
    v1Source: "css/base.css (bordered panel utility ~line 319 comment 'stat cards/sidebar sections/monitor panels'); ad-hoc group-box markup",
    v2File: "js/lib/pc-ui/widgets/card.ts",
    sample: { title: "Network", body: "Two lines of\ncard body content." },
    size: { w: 240, h: 120 },
  },
  {
    id: "expander",
    name: "Expander",
    group: "Layout / chrome",
    v1Source: "", // v1 has no GtkExpander equivalent; disclosure triangle via px-chevron + ad-hoc app markup
    v2File: "js/lib/pc-ui/widgets/expander.ts",
    sample: { title: "Advanced options", expanded: true, body: "Body shown when expanded." },
    size: { w: 240, h: 110 },
  },
  {
    id: "splitter",
    name: "Splitter",
    group: "Layout / chrome",
    v1Source: "js/splitter.js (wireSplitter) + css/cb-folder-view.css / cb-sidebar.css divider markup",
    v2File: "js/lib/pc-ui/widgets/splitter.ts",
    sample: { orientation: "vertical", leftLabel: "Sidebar", rightLabel: "Content" },
    size: { w: 240, h: 120 },
  },
  {
    id: "divider",
    name: "Divider",
    group: "Layout / chrome",
    v1Source: "css/base.css (#content h2::before dashed rule; menu separator) — static rule",
    v2File: "js/lib/pc-ui/widgets/divider.ts",
    sample: { orientations: ["horizontal", "vertical"] },
    size: { w: 200, h: 80 },
  },
  {
    id: "sidebar",
    name: "Sidebar",
    group: "Layout / chrome",
    v1Source: "js/components/cb-sidebar.js + css/cb-sidebar.css",
    v2File: "js/lib/pc-ui/widgets/sidebar.ts",
    sample: {
      sections: [
        { header: "Places", items: [{ value: "home", label: "Home", active: true }, { value: "docs", label: "Documents" }] },
        { header: "Network", items: [{ value: "shared", label: "Shared" }] },
      ],
    },
    size: { w: 180, h: 200 },
  },
  {
    id: "toolbar",
    name: "Toolbar",
    group: "Layout / chrome",
    v1Source: "js/components/cb-toolbar.js + css/cb-window.css (cb-toolbar + button chrome)",
    v2File: "js/lib/pc-ui/widgets/toolbar.ts",
    sample: { buttons: [{ glyph: "px-folder", label: "New" }, { glyph: "px-trash", label: "Delete" }, { glyph: "px-search", label: "Find" }] },
    size: { w: 260, h: 56 },
  },
  {
    id: "statusbar",
    name: "Statusbar",
    group: "Layout / chrome",
    v1Source: "css/cb-window.css (cb-statusbar: 26px min-height, 4px 10px padding, VT323/14, accent-tinted bg, top border)",
    v2File: "js/lib/pc-ui/widgets/statusbar.ts",
    sample: { text: "12 items", width: 220 },
    size: { w: 240, h: 40 },
  },
  {
    id: "app-bar",
    name: "AppBar",
    group: "Layout / chrome",
    v1Source: "", // v1 has no shared AppBar component; top action bar built ad-hoc per document app from cb-toolbar
    v2File: "js/lib/pc-ui/widgets/app-bar.ts",
    sample: { title: "Untitled", actions: [{ glyph: "px-check", label: "Save" }] },
    size: { w: 260, h: 56 },
  },

  // ── Navigation / selection (8) ──
  {
    id: "tabs",
    name: "Tabs",
    group: "Navigation / selection",
    v1Source: "js/components/cb-tabs.js + css/cb-tabs.css",
    v2File: "js/lib/pc-ui/widgets/tabs.ts",
    sample: { tabs: [{ value: "a", label: "Inbox", active: true }, { value: "b", label: "Sent" }, { value: "c", label: "Drafts" }] },
    size: { w: 260, h: 48 },
  },
  {
    id: "menu",
    name: "Menu",
    group: "Navigation / selection",
    v1Source: "js/menu.js (openMenu) + css/cb-menu.css",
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
  },
  {
    id: "context-menu",
    name: "ContextMenu",
    group: "Navigation / selection",
    v1Source: "js/context-menu.js (openContextMenu) + css/cb-menu.css",
    v2File: "js/lib/pc-ui/widgets/context-menu.ts",
    sample: {
      items: [
        { label: "Open" },
        { label: "Rename" },
        { separator: true },
        { label: "Move to Trash", danger: true },
      ],
    },
    size: { w: 200, h: 140 },
  },
  {
    id: "popover",
    name: "Popover",
    group: "Navigation / selection",
    v1Source: "css/cb-menu.css / cb-dialog.css (floating-panel chrome; v1 popovers reuse menu/dialog surfaces)",
    v2File: "js/lib/pc-ui/widgets/popover.ts",
    sample: { open: true, placement: "bottom", arrow: true, body: "Popover body content." },
    size: { w: 220, h: 120 },
  },
  {
    id: "list-tile",
    name: "ListTile",
    group: "Navigation / selection",
    v1Source: "js/icon-tile.js (tile behaviors) + css/cb-folder-view.css (tile box: leading icon + title + subtitle + trailing)",
    v2File: "js/lib/pc-ui/widgets/list-tile.ts",
    sample: {
      leadingGlyph: "px-file",
      title: "report.txt",
      subtitle: "12 KB",
      trailing: "Today",
      selected: false,
      width: 220,
    },
    size: { w: 260, h: 56 },
  },
  {
    id: "list-view",
    name: "ListView",
    group: "Navigation / selection",
    v1Source: "css/cb-folder-view.css (list layout) + js/icon-tile.js",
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
  },
  {
    id: "virtual-grid",
    name: "VirtualGrid",
    group: "Navigation / selection",
    v1Source: "css/cb-folder-view.css (icon grid layout) + js/icon-tile.js",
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
  },
  {
    id: "tree",
    name: "Tree",
    group: "Navigation / selection",
    v1Source: "js/components/cb-tree.js + css/cb-tree.css",
    v2File: "js/lib/pc-ui/widgets/tree.ts",
    sample: {
      // 3 nodes: one branch expanded with 2 leaf children (one selected), one collapsed branch
      nodes: [
        { id: "home", label: "Home", expanded: true, children: [
          { id: "docs", label: "Documents", selected: true },
          { id: "pics", label: "Pictures" },
        ] },
        { id: "net", label: "Network", children: [{ id: "shared", label: "Shared" }] },
      ],
    },
    size: { w: 220, h: 130 },
  },

  // ── Data (4) ──
  {
    id: "table",
    name: "Table",
    group: "Data",
    v1Source: "js/components/cb-table.js + css/cb-table.css",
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
  },
  {
    id: "spreadsheet",
    name: "Spreadsheet",
    group: "Data",
    v1Source: "js/apps/sheet/* grid markup + css/cb-table.css (closest v1 editable grid)",
    v2File: "js/lib/pc-ui/widgets/spreadsheet.ts",
    sample: {
      cols: ["A", "B", "C"],
      rowCount: 3,
      cells: { A1: "Item", B1: "Qty", A2: "Apples", B2: "5" },
      activeCell: "A2",
    },
    size: { w: 280, h: 140 },
  },
  {
    id: "empty",
    name: "Empty",
    group: "Data",
    v1Source: "js/components/cb-empty.js + css/cb-empty.css",
    v2File: "js/lib/pc-ui/widgets/empty.ts",
    sample: { text: "No messages yet", size: "md" },
    size: { w: 240, h: 80 },
  },
  {
    id: "progress",
    name: "Progress",
    group: "Data",
    v1Source: "css/base.css (progress + ::-webkit/-moz-progress-* , lines ~374-403)",
    v2File: "js/lib/pc-ui/widgets/progress.ts",
    sample: {
      variants: [
        { variant: "default", value: 0.6 },
        { variant: "thin", value: 0.6 },
        { variant: "indeterminate-pulse" },
      ],
      width: 180,
    },
    size: { w: 220, h: 110 },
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
  },
  {
    id: "document-window",
    name: "DocumentWindow",
    group: "Window / app root",
    v1Source: "js/document-window.js + js/components/cb-window.js + css/cb-window.css (.cb-title-icon/.cb-title-label/.cb-title-chevron, dirty close tint)",
    v2File: "js/lib/pc-ui/widgets/document-window.ts",
    sample: { fileIcon: "px-file", title: "Draft", dirty: true, width: 240, height: 140, body: "Document body." },
    size: { w: 280, h: 180 },
  },
  {
    id: "dialog",
    name: "Dialog",
    group: "Window / app root",
    v1Source: "js/dialog.js (alertDialog/confirmDialog/customDialog) + css/cb-dialog.css",
    v2File: "js/lib/pc-ui/widgets/dialog.ts",
    sample: {
      title: "Confirm",
      message: "Delete this file? This cannot be undone.",
      buttons: [{ label: "Cancel" }, { label: "Delete", kind: "danger" }],
    },
    size: { w: 300, h: 160 },
  },

  // ── Media (visual: Img) ──
  {
    id: "img",
    name: "Img",
    group: "Media",
    v1Source: "", // native <img> with object-fit; presentation widget
    v2File: "js/lib/pc-ui/widgets/img.ts",
    sample: { src: "img/icons/pixelarticons/image.svg", fit: "contain", width: 64, height: 64 },
    size: { w: 100, h: 100 },
  },

  // ── DOM-only (visual chrome only: RichTextEditor, CodeEditor, Video; inner surface out of scope) ──
  {
    id: "rich-text-editor",
    name: "RichTextEditor",
    group: "DOM-only",
    v1Source: "js/apps/page/* contenteditable surface + base.css (chrome we own around ProseMirror)",
    v2File: "js/lib/pc-ui-dom/widgets/rich-text-editor.ts",
    sample: { content: "Editable text.", width: 220, height: 90, note: "capture editor surface chrome only" },
    size: { w: 260, h: 130 },
  },
  {
    id: "code-editor",
    name: "CodeEditor",
    group: "DOM-only",
    v1Source: "js/code-editor.js (CodeMirror) — chrome we own around the CM surface",
    v2File: "js/lib/pc-ui-dom/widgets/code-editor.ts",
    sample: { content: "const x = 1;\nconsole.log(x);", width: 220, height: 90, note: "capture editor surface chrome only" },
    size: { w: 260, h: 130 },
  },
  {
    id: "video",
    name: "Video",
    group: "DOM-only",
    v1Source: "", // native <video> + media controls; we own the box chrome only
    v2File: "js/lib/pc-ui-dom/widgets/video.ts",
    sample: { width: 200, height: 120, poster: "black frame", note: "capture box + control bar chrome only" },
    size: { w: 240, h: 160 },
  },
  {
    id: "webview",
    name: "Webview",
    group: "DOM-only",
    v1Source: "", // native <iframe sandbox>; chrome we own is the bordered frame
    v2File: "js/lib/pc-ui-dom/widgets/webview.ts",
    sample: { width: 200, height: 120, note: "capture bordered frame chrome only" },
    size: { w: 240, h: 160 },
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
