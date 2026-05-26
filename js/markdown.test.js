// @ts-nocheck
import { test, expect } from 'bun:test';
import { escapeHtml, mdToHtml, wrapMarkdownHtml } from './markdown.js';

test('escapeHtml neutralizes markup characters', () => {
  expect(escapeHtml('<script>alert("x" & \'y\')</script>')).toBe(
    '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;'
  );
});

test('headings render at the right level', () => {
  expect(mdToHtml('# Title')).toBe('<h1>Title</h1>');
  expect(mdToHtml('### Sub')).toBe('<h3>Sub</h3>');
});

test('paragraphs join wrapped lines and split on blank line', () => {
  expect(mdToHtml('one\ntwo\n\nthree')).toBe('<p>one two</p>\n<p>three</p>');
});

test('unordered and ordered lists', () => {
  expect(mdToHtml('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
  expect(mdToHtml('1. a\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>');
});

test('inline emphasis, bold, code, links and images', () => {
  expect(mdToHtml('**bold** and *italic* and `code`')).toBe(
    '<p><strong>bold</strong> and <em>italic</em> and <code>code</code></p>'
  );
  expect(mdToHtml('[text](https://example.com)')).toBe(
    '<p><a href="https://example.com">text</a></p>'
  );
  expect(mdToHtml('![alt](img.png)')).toBe('<p><img src="img.png" alt="alt"></p>');
});

test('raw HTML in markdown text is escaped, not passed through', () => {
  expect(mdToHtml('a <b>x</b> c')).toBe('<p>a &lt;b&gt;x&lt;/b&gt; c</p>');
});

test('wrapMarkdownHtml produces a full document embedding the body', () => {
  const doc = wrapMarkdownHtml('<p>hi</p>');
  expect(doc).toContain('<!doctype html>');
  expect(doc).toContain('<p>hi</p>');
  expect(doc).toContain('css/tokens.css');
});
