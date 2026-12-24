// One version's preview — an image, a line diff against the current content,
// or a note — shared by the History panel (./document-history.ts) and the
// Version History dialog (shell/file-manager/version-history.ts).
import { blobToDataUrl } from "../../../platform/blob.ts";
import { readById, readVersionById } from "../../files.ts";
import { collapseContext, diffLines } from "../../../std/diff.ts";
import { Box } from "../../../gui/internal/widgets/box.ts";
import { Image } from "../../../gui/internal/widgets/image.ts";
import { Text } from "../../../gui/internal/widgets/text.ts";
import {
  autoLength,
  ch,
  foregroundColor,
  inputColor,
  percent,
  shareColor,
  warningColor,
} from "../../../gui/internal/widgets/widget.ts";
import { decodeRichTextDocument, richTextDocumentPolicy } from "../../../gui/rich-text-codec.ts";

/** Version History compares admitted markup so formatting-only edits remain
 * visible when one revision is HTML and the other is a versioned tree. */
export function documentVersionPair(
  type: string | undefined,
  historical: string,
  current: string,
): readonly [string, string] | null {
  if (type !== "page") return [historical, current];
  const policy = richTextDocumentPolicy(() => false);
  try {
    return [
      decodeRichTextDocument(historical, policy).html,
      decodeRichTextDocument(current, policy).html,
    ];
  } catch {
    return null;
  }
}

/** The picture a version is, as a data URL: a painting has one for its body,
 *  and a picture file its bytes. */
async function pictureOf(snapshot: { type?: string; body?: unknown; blob?: unknown }) {
  const { type, body, blob } = snapshot;
  if (typeof body === "string" && (type === "image" || body.startsWith("data:image/"))) return body;
  return blob instanceof Blob && blob.type.startsWith("image/") ? blobToDataUrl(blob) : null;
}

// A dim 13px note line — reproduces `.yore-vh-note` (fg(.6), 2px 0 4px pad).
function note(text: string) {
  return new Text().size(13).foreground(foregroundColor(0.6)).padT(2).padB(4).text(text);
}

// Render a collapsed line diff (version → current) into `panel` (a Box
// widget, already cleared by the caller). Marker glyphs are plain text on
// a presentational column, not icons — they're diff notation, same as a
// terminal diff (kept as literal +/− characters, not glyph sprites).
function renderDiff(panel: Box, versionBody: string, currentBody: string) {
  const lines = diffLines(versionBody, currentBody);
  const diff = lines && collapseContext(lines);
  if (!diff) {
    panel.child(note("Too large to diff — showing this version's content."));
    panel.child(
      new Text(versionBody).style("codeBlock").maxH(160).scrollY().size(14).lineHeight(1.25).m(0),
    );
    return;
  }
  if (!diff.some((l) => l && (l.kind === "del" || l.kind === "add"))) {
    panel.child(note("Same content as the current file."));
    return;
  }
  panel.child(note("Changes since this version — − this version, + current"));
  const box = new Box().maxH(160).scrollY().size(14).lineHeight(1.25);
  for (const line of diff) {
    if (!line) continue;
    if (line.kind === "skip") {
      box.child(
        new Box()
          .foreground(foregroundColor(0.45))
          .italic()
          .padY(1)
          .text(`⋯ ${String(line.count)} unchanged line${line.count === 1 ? "" : "s"}`),
      );
      continue;
    }
    const row = new Box().flexRow().gap(6).preWrap().wordBreak("break-word");
    if (line.kind === "del") row.foreground(warningColor(1)).background(warningColor(0.08));
    else if (line.kind === "add") row.foreground(shareColor(1)).background(shareColor(0.08));
    const marker = new Text(line.kind === "del" ? "−" : line.kind === "add" ? "+" : " ")
      .style("inline")
      .flexNone()
      .w(ch(1))
      .noSelect();
    const text = new Text(line.text || " ").style("inline");
    row.child(marker).child(text);
    box.child(row);
  }
  panel.child(box);
}

/** Fills `panel` with one version's preview: an image, a line diff against
 *  the current content, or a note. */
export async function fillVersionPreview(panel: Box, entryId: string, vid: number) {
  const version = await readVersionById(entryId, vid);
  const snapshot = version?.snapshot;
  if (!snapshot) {
    panel.child(new Text().text("This version is gone."));
    return;
  }
  const picture = await pictureOf(snapshot);
  if (picture !== null) {
    const img = new Image()
      .lazy()
      .pixelated()
      .w(autoLength())
      .h(autoLength())
      .maxW(percent(100))
      .maxH(160)
      .border(foregroundColor(0.2))
      .background(inputColor());
    // `<img>` is inline by default — its containing line box stays at least
    // font-line-height tall even with vertical-align, so a 1px-tall preview
    // still reserved ~20px of panel height. The classic `.yore-vh-image` rule
    // set `display: block` to collapse the panel to the image's own height.
    img.block();
    img.alt("Version preview");
    img.source(picture);
    panel.child(img);
    return;
  }
  if (typeof snapshot.body === "string") {
    let currentBody = "";
    try {
      const cur = await readById(entryId);
      currentBody = typeof cur.body === "string" ? cur.body : "";
    } catch {}
    if (snapshot.type === "page") {
      const pair = documentVersionPair("page", snapshot.body, currentBody);
      if (!pair) {
        panel.child(note("Preview unavailable for this Page version."));
        return;
      }
      renderDiff(panel, pair[0], pair[1]);
      return;
    }
    renderDiff(panel, snapshot.body, currentBody);
    return;
  }
  panel.child(note("No preview for this file type."));
}

/** One version's preview — an image, a line diff against the current
 *  content, or a note — for a surface of its own (the History panel). */
export async function buildVersionPreview(entryId: string, vid: number) {
  const panel = new Box().flexCol();
  try {
    await fillVersionPreview(panel, entryId, vid);
  } catch (err) {
    console.error("[version-history] preview failed:", err);
    panel.child(new Text().text("Preview failed."));
  }
  return panel;
}
