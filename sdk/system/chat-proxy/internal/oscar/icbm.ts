import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
// Channel 1 ICBM delivered by the BOS host to a classic AIM client.
import { concatBytes, encodeTlv, u16be } from "./tlv.ts";

const enc = new TextEncoder();

export function encodeIncomingIm(screenName: string, text: string, cookie: Uint8Array): Uint8Array {
  if (cookie.length !== 8) throw new Error("ICBM cookie must be eight bytes");
  const name = enc.encode(screenName);
  if (name.length > 255) throw new Error("ICBM screen name is too long");

  // AIM 4.x expects the 05/01 capabilities fragment before the 01/01 text
  // fragment. A non-ASCII message uses the OSCAR UCS-2 encoding (UTF-16BE).
  let ascii = true;
  for (const char of text) {
    if (char.charCodeAt(0) > 0x7f) {
      ascii = false;
      break;
    }
  }
  const message = ascii ? enc.encode(text) : new Uint8Array(text.length * 2);
  if (!ascii) {
    for (let i = 0; i < text.length; i++) {
      message[i * 2] = text.charCodeAt(i) >> 8;
      message[i * 2 + 1] = text.charCodeAt(i) & 0xff;
    }
  }
  const imData = concatBytes(
    Uint8Array.of(0x05, 0x01),
    u16be(1),
    Uint8Array.of(1),
    Uint8Array.of(0x01, 0x01),
    u16be(message.length + 4),
    u16be(ascii ? 0 : 2),
    u16be(0),
    message,
  );

  return concatBytes(
    cookie,
    u16be(1), // normal IM channel
    Uint8Array.of(name.length),
    name,
    u16be(0), // sender warning level
    u16be(1), // one sender-info TLV
    encodeTlv(0x0001, u16be(0x0050)), // user class
    encodeTlv(0x0002, imData),
  );
}

/** Decode the ordered 05/01 capabilities and 01/01 text fragments in TLV 2. */
export function decodeOutgoingImText(data: Uint8Array): string {
  let offset = 0;
  const sections: string[] = [];
  while (offset + 4 <= data.length) {
    const tag = checkedInvariant(data[offset], "required data[offset]");
    const version = checkedInvariant(data[offset + 1], "required data[offset + 1]");
    const length =
      (checkedInvariant(data[offset + 2], "required data[offset + 2]") << 8) |
      checkedInvariant(data[offset + 3], "required data[offset + 3]");
    offset += 4;
    if (offset + length > data.length) return "";
    if (tag === 1 && version === 1 && length >= 4) {
      const charset =
        (checkedInvariant(data[offset], "required data[offset]") << 8) |
        checkedInvariant(data[offset + 1], "required data[offset + 1]");
      const bytes = data.subarray(offset + 4, offset + length);
      if (charset === 2) {
        if (bytes.length % 2 !== 0) return "";
        sections.push(new TextDecoder("utf-16be").decode(bytes));
      } else if (charset === 3) {
        sections.push(new TextDecoder("iso-8859-1").decode(bytes));
      } else {
        sections.push(new TextDecoder().decode(bytes));
      }
    }
    offset += length;
  }
  return aimHtmlToText(sections.join(""));
}

function aimHtmlToText(html: string): string {
  // AIM wraps even unformatted IMs in HTML/BODY tags. Keep line breaks while
  // removing formatting, then decode the entities produced by its editor.
  return html
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#(?:x[0-9a-f]+|[0-9]+)|amp|lt|gt|quot|apos|nbsp);/gi, (_, entity: string) => {
      if (entity.startsWith("#")) {
        const hex = entity[1]?.toLowerCase() === "x";
        const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        return point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
      }
      return checkedInvariant(
        ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[
          entity.toLowerCase()
        ],
        'required (\n        { amp: "&", lt: "<", gt: ">", quot: \'"\', apos: "\'", nbsp: " " } as Record<string, string>\n      )[entity.toLowerCase()]',
      );
    })
    .trim();
}
