# Large toolkit collections

ColumnBrowser, IconGrid, Repeater, Sidebar, and PropertyGrid keep their item data while creating widgets only for the visible range and a small overscan. Lists of at most 100 items keep their original child layout.

Selection and keyboard navigation use item identities and indexes, including Home, End, PageUp, PageDown, and offscreen reveal where those controls support the keys. A row's widget exists only while it is nearby: `ColumnBrowser.itemWidget(id)` can return `null` for an offscreen item, and `IconGrid.tileWidget(id)` creates a stable tile on demand. Repeater keeps caller-created row widgets alive while they are detached, then reattaches the same widgets on scroll. Its measured row sizes replace its initial 24 px estimate as each row enters the window. IconGrid grows its row estimate when a visible tile needs more height. Group captions in Sidebar and PropertyGrid scroll with their rows; neither control makes captions sticky.

File drag and drop stays on each realized tile or row. A caller that needs to wire a ColumnBrowser row should use `onRowNeeded`, which runs when that row enters the window. IconGrid's `tileWidget` remains available for configuring a file tile before it is visible.

Printing a generic widget captures its current viewport. To print an entire large collection, use its source data to build a document; scrolling windows are not a pagination API.

Structural controls reject collection-sized input before building children. Segmented, TabbedPane, DocumentTabs, and ToolPalette accept at most 128 choices; DockLayout accepts at most 64 panels and 128 arrangement nodes. Grouped IconGrid tiles are limited to 64. Sidebar rows with caller-owned widget labels, trailing widgets, or extras, and PropertyGrid sections with caller-owned content or tools, accept at most 100 visible rows; plain rows and section captions use the windowed path. The thrown `StructuralInputLimitError` names the control, received count, and limit, so an oversized call cannot silently show a partial control.
