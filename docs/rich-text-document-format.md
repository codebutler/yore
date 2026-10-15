# Rich-text document format

`sdk/gui/rich-text-codec.ts` defines a versioned, renderer-neutral representation of the admitted editing tree. The first line is `YORE-RICH-TEXT`, followed by a newline and a JSON record:

```json
{"format":"yore.rich-text-tree","version":1,"root":{"nodeType":11,"namespace":null,"attributes":{},"childNodes":[]}}
```

The root is a document fragment. Each node records its type, namespace, attributes, and structural children; text and comments record their data. Namespaced attributes and HTML template content have explicit fields. The format stores document content only: selection, undo history, layout, and renderer objects do not belong in it. A new incompatible shape requires a new version.

`encodeRichTextDocument` validates the tree and applies the document's import policy before writing. `decodeRichTextDocument` validates a versioned record and reapplies that policy. A body without the header is imported as historical HTML through the same policy and identified as `legacy-html`; decoding does not rewrite its stored bytes. Unknown versions and malformed trees fail explicitly.

Page still saves HTML in its VFS records and exchanges HTML in its YoreLink session. The editor can now admit a decoded tree directly through `RichTextEditor.loadTree`, returning an HTML checkpoint for current readers without reparsing the tree. Moving Page files or collaboration to this format also requires updates to other Page-body readers such as Filer's preview and a peer compatibility plan for the existing Y.Text `html` channel. Those changes should land together; the codec and tree-load action leave current files and sessions intact.
