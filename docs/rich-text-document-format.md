# Rich-text document format

`sdk/gui/rich-text-codec.ts` defines a versioned, renderer-neutral representation of the admitted editing tree. The first line is `YORE-RICH-TEXT`, followed by a newline and a JSON record:

```json
{"format":"yore.rich-text-tree","version":1,"root":{"nodeType":11,"namespace":null,"attributes":{},"childNodes":[]}}
```

The root is a document fragment. Each node records its type, namespace, attributes, and structural children; text and comments record their data. Namespaced attributes and HTML template content have explicit fields. The format stores document content only: selection, undo history, layout, and renderer objects do not belong in it. A new incompatible shape requires a new version.

`encodeRichTextDocument` validates the tree and applies the document's import policy before writing. `decodeRichTextDocument` validates a versioned record and reapplies that policy. A body without the header is imported as historical HTML through the same policy and identified as `legacy-html`; decoding does not rewrite its stored bytes. Unknown versions and malformed trees fail explicitly.

Page saves a versioned tree after the first edit. Loading historical HTML or an existing tree seeds a canonical tree comparison, so an unchanged close does not rewrite the file. Drafts still start as HTML. The editor admits a decoded tree directly through `RichTextEditor.loadTree`. Filer Quick Look and its sidebar show admitted rendered text from either format; Version History compares admitted HTML so formatting changes stay visible. Malformed records show an unavailable preview. Page continues to exchange HTML in its YoreLink session for existing peers. Changing collaboration requires a peer compatibility plan for the existing Y.Text `html` channel.
