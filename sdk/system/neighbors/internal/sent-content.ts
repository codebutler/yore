// What a file sent to a YoreNet neighbor holds, as the one text a write
// carries: words as they are, and a picture as a data URL. Those are what every
// version of Yore keeps as the same bytes, on every kind of disk. Other bytes,
// and more of them than one request carries, go in pieces (`openWriter` of the
// source); to a computer that knows none of that they are refused, before
// anything is sent.

import { YoreError } from "../../../std/errors.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import { MAX_BYTES } from "./protocol.ts";

async function wordsIn(content: Blob): Promise<string | null> {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const text = decoder.decode(await content.arrayBuffer());
    // Words that would be taken for a data URL are not sent as words.
    return text.includes("\0") || text.startsWith("data:") ? null : text;
  } catch {
    return null;
  }
}

async function dataUrl(picture: Blob, mime: string): Promise<string> {
  const bytes = new Uint8Array(await picture.arrayBuffer());
  let text = "";
  // As many arguments as every engine takes in one call.
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return `data:${mime};base64,${btoa(text)}`;
}

export async function sentBody(
  content: Blob | string,
  type: string,
  name: string,
): Promise<string> {
  let body: string | null = null;
  const fits = typeof content === "string" || content.size <= MAX_BYTES;
  if (typeof content === "string") body = content;
  else if (fits) {
    const named = mimeForName(name);
    const mime = [content.type, named].find((one) => one.startsWith("image/"));
    if (type === "image" || named.startsWith("image/"))
      body = await dataUrl(content, mime?.replace(/\s/g, "") ?? "image/png");
    else {
      body = await wordsIn(content);
      if (body === null)
        throw new YoreError(
          `“${name}” was not sent: that computer’s version of Yore takes only text and pictures`,
          "ENOTSUP",
        );
    }
  }
  if (body === null || body.length > MAX_BYTES)
    throw new YoreError(
      `“${name}” was not sent: that computer’s version of Yore takes files of up to ${String((MAX_BYTES * 3) / 4 / 1024)} KB`,
      "ETOOBIG",
    );
  return body;
}
