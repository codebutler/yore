# On-request collection content

`IconGrid` and `Repeater` have two ownership modes.

## Caller-owned widgets

`IconGrid.tile()`, `iconTile()`, and `fileTile()`, and Repeater's normal child methods accept widgets the caller already built. Virtual scrolling detaches their wrappers or frames, but keeps the caller's content widget alive. Existing callers can continue to mutate those widgets directly. Use this mode when the collection is small or widget identity across scrolling is important.

## Data-backed widgets

`IconGrid.data(items, makeContent)` and `Repeater.data(items, makeRow)` build content only for the visible window. They dispose that content when it leaves. A later visit calls the factory again, so persistent state belongs in the item data or another model, not in the widget instance.

```ts
const grid = new IconGrid().data(files, (id, file) => {
  const tile = makeFileTile(file.title, file.glyph, file.badges);
  tile.own(subscribeToFile(id, (status) => tile.syncing(status)));
  return tile;
});
```

The callback must finish synchronously. An asynchronous lookup may update a live widget later, but should check that it has not been disposed before applying the result. Own subscriptions and other cleanup on the returned widget.

`IconGrid.tileWidget(id)` can construct a wrapper for an offscreen item. In data-backed mode, prefer `visibleTileWidget(id)` when work applies only to displayed tiles. Call `revealTile(id)` before an action such as inline rename, then read the newly visible content. A drag source that must receive its end event after autoscroll can call `holdTile(id)` at drag start and invoke the returned release function at drag end. The grid keeps that one source mounted in the meantime.

Use `Repeater.data()` to replace a data-backed collection. Direct `append`, `insert`, and `remove` are for the caller-owned child mode and throw while data mode is active. Selection is an index in data mode, independent of a temporary row widget. Rows given by key (`rowKeys` with `onRowNeeded`, which `ListView` and Wren's `items(source)` use) keep their pick on the key (`selectedKey`), so it survives reordering; Wren's `selectedItem` follows the item itself.

These synchronous widget factories are TypeScript-only. Wren's worker VM cannot return a widget to the UI host during a render request; Wren callers keep using the existing widget APIs.
