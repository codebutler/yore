import { expect, test } from "bun:test";
import { richInnerHtml } from "../../sdk/gui/rich-text-codec.ts";
import { ATOM, BREAK, sequenceOf, treeOf } from "./share-sequence.ts";
import { countedLetters, edited, pageOf, randomFrom } from "./testing/people.ts";

const again = (html: string): string => richInnerHtml(treeOf(sequenceOf(pageOf(html))));

test("a page comes back as the same HTML", () => {
  for (const html of [
    "",
    "text",
    "<p>One</p><p>Two</p>",
    "<p></p><p><br></p><p>a<br>b</p>",
    "<p><b>one <i>two</i></b><i> three</i></p>",
    // Equal looks side by side, and in another order.
    "<p><b>one</b><b> two</b><b>three</b></p>",
    "<p><i><b>x</b></i><b><i>y</i></b></p>",
    '<p><span style="color:red"><span style="color:blue">x</span> y</span><span style="color:red">z</span></p>',
    '<p style="text-align:center;color:red" class="big">x</p>',
    '<p><span style="font-family:&quot;a;b&quot;,serif">q</span></p>',
    "<ul><li>a<ul><li>b</li><li>c</li></ul>d</li><li></li></ul><hr><p>x</p>",
    "<ul>\n <li>a</li>\n <li>b</li>\n</ul>\n",
    '<ol start="3"><li value="2">x</li></ol>',
    '<table><tbody><tr><td>a</td><td></td></tr><tr><td colspan="2"><p>b</p><p>c</p></td></tr></tbody></table>',
    '<p>a<img src="data:image/png;base64,AAAA" style="float:left;width:20px">b</p>',
    '<p>x <svg viewBox="0 0 1 1"><text x="1" fill="red">Hi</text></svg> y</p>',
    "<blockquote><p>a</p><p>b</p></blockquote>loose<p>c</p>also",
    "<p><b></b>a<i></i></p>",
    '<p><a href="https://a.example/?q=1|2;3">l</a><font face="Arial" size="3">f</font></p>',
    "<div><p>a</p></div><div>b<p>c</p>d</div>",
    "<b><p>a</p></b>",
    "<h1>T</h1><pre>a\n  b</pre>",
    // The signs that stand for a break and an object, as letters.
    `<p>${ATOM} ${BREAK} 😀 é</p>`,
  ]) {
    const page = richInnerHtml(pageOf(html));
    expect(again(page)).toBe(page);
  }
});

test("any page that edits can make comes back as the same HTML", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const random = randomFrom(seed);
    let page = pageOf("<h1>Title</h1><p>one <b>two</b> three</p><ul><li>a</li><li>b</li></ul>");
    let before = sequenceOf(page);
    for (let step = 0; step < 30; step++) {
      page = edited(page, random, countedLetters().next);
      const next = sequenceOf(page, before);
      expect(richInnerHtml(treeOf(next))).toBe(richInnerHtml(page));
      before = next;
    }
  }
});

test("blocks, objects and looks that stay keep their ids and places", () => {
  const before = sequenceOf(
    pageOf(
      '<p><b>one</b> two</p><ul><li>a</li><li>b <img src="data:image/png;base64,AAAA"></li></ul>',
    ),
  );
  const next = sequenceOf(
    pageOf(
      '<p><i>new</i></p><p><b>one</b> and two</p><ul><li>a</li><li>b <img src="data:image/png;base64,AAAA"></li></ul>',
    ),
    before,
  );
  expect([...next.lines.values()].slice(1)).toEqual([...before.lines.values()]);
  expect([...next.atoms.values()]).toEqual([...before.atoms.values()]);
  const bold = ({ runs }: typeof next) => runs.find(({ look }) => "B" in look)?.look;
  expect(bold(next)).toEqual(bold(before));
});

test("a property of a style can change without the others", () => {
  const before = sequenceOf(pageOf('<p style="text-align:left;color:red">x</p>'));
  const next = sequenceOf(pageOf('<p style="text-align:center;color:red">x</p>'), before);
  const [was, is] = [before, next].map(({ lines }) => lines.get(1)?.[0]?.parts ?? {});
  expect(is?.["style.color"]).toBe(was?.["style.color"]);
  expect(is?.["style.text-align"]).not.toBe(was?.["style.text-align"]);
});
