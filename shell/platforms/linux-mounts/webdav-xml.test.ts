import { expect, test } from "bun:test";
import { readMultistatus } from "./webdav-xml.ts";

test("a folder's listing, in any prefix and with whatever else is said", () => {
  const { entries, named, unset, isWhole } = readMultistatus(`<?xml version="1.0"?>
<!-- <D:response> -->
<D:multistatus xmlns:D="DAV:" xmlns:oc="http://owncloud.org/ns">
 <D:response><D:href>/dav/a%20b/</D:href>
  <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype>
   <D:getlastmodified>Mon, 04 Jan 2021 10:00:00 GMT</D:getlastmodified></D:prop>
   <D:status>HTTP/1.1 200 OK</D:status></D:propstat>
  <D:propstat><D:prop><D:getcontentlength/></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>
 </D:response>
 <D:response><D:href>/dav/a%20b/x&amp;&#x79;.txt</D:href>
  <D:propstat><D:prop><D:resourcetype/><D:getcontentlength>12</D:getcontentlength><oc:id>7</oc:id></D:prop>
   <D:status>HTTP/1.1 200 OK</D:status></D:propstat>
 </D:response>
</D:multistatus>`);
  expect(entries).toMatchObject([
    { href: "/dav/a%20b/", isFolder: true, size: null, modifiedAt: Date.UTC(2021, 0, 4, 10) },
    { href: "/dav/a%20b/x&y.txt", isFolder: false, size: 12, modifiedAt: 0 },
  ]);
  expect({ named, unset, isWhole }).toEqual({ named: 2, unset: [404], isWhole: true });
});

test("one of several files that was refused is told, and nonsense is nothing", () => {
  expect(
    readMultistatus(
      `<multistatus xmlns="DAV:"><response><href>/x</href><status>HTTP/1.1 423 Locked</status></response></multistatus>`,
    ),
  ).toMatchObject({ entries: [], named: 1, refused: [423], isWhole: true });
  expect(readMultistatus("<html><p>Hello</html>").entries).toEqual([]);
  expect(readMultistatus("<a><b x='").entries).toEqual([]);
});

test("an answer that breaks off is not whole, however it does", () => {
  const all = `<m:multistatus xmlns:m="DAV:"><m:response a="1>2"><m:href><![CDATA[/a<b]]></m:href><m:propstat><m:prop><m:resourcetype/></m:prop><m:status>HTTP/1.1 200 OK</m:status></m:propstat></m:response></m:multistatus>`;
  expect(readMultistatus(all)).toMatchObject({ isWhole: true, entries: [{ href: "/a<b" }] });
  for (let length = 0; length < all.length; length++)
    expect(readMultistatus(all.slice(0, length)).isWhole).toBe(false);
  for (const wrong of ["<html></html>", `${all}<x/>`, all.replace("<m:prop>", "<m:prop><!--")])
    expect(readMultistatus(wrong).isWhole).toBe(false);
});

test("what never closes costs no more than its length", () => {
  const since = performance.now();
  for (const piece of ["<!--", "<a b='", "<![CDATA[", "<?x ", "<a>", "&#"])
    expect(readMultistatus(`<multistatus>${piece.repeat(200_000)}`).isWhole).toBe(false);
  expect(performance.now() - since).toBeLessThan(5000);
});
