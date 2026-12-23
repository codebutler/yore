import { expect, test } from "bun:test";
import { browserThumbnails } from "./browser-thumbnails.ts";
import { movieContainer } from "./movie-container.ts";

const bytes = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

const PLAYLIST =
  "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:9,\nhttp://example.invalid/a.ts\n#EXT-X-ENDLIST\n";

test("a movie is known by its first bytes", () => {
  expect(movieContainer(bytes("\0\0\0\x20ftypisom\0\0"))).toBe("video/mp4");
  expect(movieContainer(bytes("\0\0\0\x14ftypqt  \0\0"))).toBe("video/mp4");
  for (const box of ["moov", "mdat", "wide", "free", "skip"])
    expect(movieContainer(bytes(`\0\0\0\x08${box}\0\0\0\0`))).toBe("video/mp4");
  expect(movieContainer(bytes("\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81"))).toBe(
    "video/webm",
  );
  expect(movieContainer(bytes("OggS\0\x02\0\0\0\0\0\0"))).toBe("video/ogg");
});

test("a playlist, a page and a short file are no movies", () => {
  expect(movieContainer(bytes(PLAYLIST))).toBeNull();
  expect(movieContainer(bytes(" \n" + PLAYLIST))).toBeNull();
  expect(movieContainer(bytes('<?xml version="1.0"?><MPD/>'))).toBeNull();
  expect(movieContainer(bytes("ftyp"))).toBeNull();
});

test("a playlist named a movie never reaches a player", async () => {
  // There is no document here: making a video element would throw.
  const planted = new Blob([PLAYLIST], { type: "video/mp4" });
  expect(await browserThumbnails.render({ kind: "video", bytes: planted }, 64)).toBeNull();
});
