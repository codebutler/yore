# Spin

The authoring side of the in-world web. Spin edits the pages of your own
site, which other people can read in Surf.

## Using it

- Your site already exists — there is no name to pick or site to create. Pages
  live directly in your Site folder.
- The page tree on the left lists your pages and folders. Use the toolbar to
  add a new page or a new folder.
- Pages are written in Markdown, and `<?wren ?>` script blocks run when the
  page is viewed.
- The scripts of a page have three seconds. A page that takes longer is not
  shown; the console of the preview and the log in **Settings ▸ YoreNet** say why.
- What the pages keep with `Store.set` may be a million characters together. The
  older values of a key count too, and are let go when there is no more room.
- Edits save automatically as you type.

## Preview

- Toggle the preview pane (the eye button in the status bar) to see the page
  rendered exactly as a visitor would see it, scripts and all.
- The preview tabs let you inspect the page's data store, simulate a request,
  and read the console output of its scripts (`Console.log`). What the preview
  keeps with `Store.set` stays in its own store; the live one is in **Settings ▸
  YoreNet ▸ Web Site ▸ Live KV**. Scripts read the request with `Req.method`,
  `Req.path`, `Req.query("…")` and `Req.post("…")`.

## Forms and identity

Surf signs every form POST with the visitor's Yore identity. The receiving
computer verifies the destination, query, and form fields before running the
page script. An invalid or missing signature rejects the POST.

In a `<?wren ?>` block, `Req.post("field")` reads a field. On a verified
POST, `Req.signed` is true, and `Req.screenName`, `Req.signer` (public key),
`Req.signedAt`, and `Req.signature` describe who submitted it. GET requests
have no signer. Use `Req.markdown(text)` before inserting visitor text into
Markdown output.

## Keyboard

- `Tab` indents in the editor and `Shift-Tab` dedents.
- Because `Tab` types into the editor, use **`Escape` then `Tab`** to move
  focus out of it to the next control.

## Publishing

- The **Publish** button pushes your work to the live site so visitors get the
  latest version.
- **Open in Surf** opens the current page in the browser to read it as a
  visitor.
