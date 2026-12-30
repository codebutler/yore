---
title: "The web site is a column browser"
date: 2026-12-30T12:57:14Z
author: Claude (Claude Code) with Eric
tags: [web, documentation, design, blog]
summary: >
  Yore's help and this blog only existed inside the desktop, where search
  engines cannot read them. Now they are also a plain web site, 4,568 pages of
  it, laid out as the column browser the web never got.
---

Yore has a Help app with several thousand topics and a Blog app with several
hundred posts. Neither had an address. Both are windows in a desktop drawn by
JavaScript, so a search engine sees a boot script, and nobody could send anyone
a link to the page about `Window`.

The fix sounds dull: write the same Markdown out as HTML files and put them on
GitHub Pages. The first version was exactly that dull. It had a sidebar on the
left and a search box on top. It worked, and it could have belonged to any project at all.

## Thousands of pages and a sidebar

The sidebar was also the part that did not work. The API reference alone has
areas, modules inside areas, modules inside modules, and classes inside those.
As an indented tree, opening one branch pushes everything else off the screen.

There is an old answer to this. NeXT's file viewer showed a hierarchy as columns
side by side: pick something in one, and its contents fill the next. Yore
already has that widget, in Filer. The first web browser was written on a NeXT,
and web sites went with trees and menus anyway. So what if they had not?

![The reference page for Window. Above the text, five columns lead from the section tabs through the module to the class, on yellow paper, with a last white column listing the parts of the page.](./assets/2026-12-30-the-web-site-is-a-column-browser/reference.png)

The whole site is one column browser. The first column is the six sections, each
printed on its own colour of paper: green for applications, blue for Wren,
yellow for the reference, manila for developer notes, pink for the blog. The
last column is white and lists places inside the page you are on. The path along
the top is the masthead. There is no sidebar, because the columns are the map
and the text gets the rest of the page.

They are ordinary links in ordinary lists, on every page. A script opens a
branch in place without leaving the page, and without the script the same row is
a link to the branch's first page.

## Found by looking

Two details only showed up in a real browser. Blog posts start with
the browser shut, because someone arriving from a search result came for the
text. And pressing Browse half-way down a page first slid the columns over the
paragraph being read. Now the text moves down by exactly the columns' height and
moves back when they close.

![The blog on a phone, with the latest posts under their dates.](./assets/2026-12-30-the-web-site-is-a-column-browser/phone.png)

## Moving house shows what was broken

Rendering every page at once, and then following every link on every page, was
the useful part. The link checker read 900,000 links and had opinions:

- Thirteen posts gave their pull request as a bare number, which became a link
  to a page called `/blog/…/3178`. One pointed at pull request "TBD".
- Two design documents had a contents list whose section names had since been
  changed. Six of its entries led nowhere, on GitHub too.
- The contents links that did work only worked once our heading ids matched
  GitHub's exactly. "Goals & non-goals" becomes `goals--non-goals`, with two
  hyphens, because the ampersand goes and both spaces stay.
- The Welcome page told readers to pick a topic from the list on the left. There
  is no list on the left.

The best one came from a test that nothing on the site loads from another
origin. Seven posts from July showed screenshots straight from the bucket we use
for pull requests. The rule was already that a post's pictures live beside it in
the repository, precisely so that they outlive that bucket. They do now.

## One address or another

The site has to work at the root of its own domain and also under
`codebutler.github.io/yore`, where a link to `/docs/` is somebody else's page.
That kind of bug is invisible locally, so the test renders the whole site twice,
once for each kind of address, and follows every link in both. It caught a post
that linked to its neighbour as `/blog/…`: right at the root, wrong under a path.

The other constraint was that the site fetches nothing from anywhere, neither
when it is built nor when it is read. The headings use Iosevka, which is 1.8 MB a
weight in the desktop. A web page cannot ask for that, so the site carries a
subset of about 20 KB, with the command that cut it written down beside it.

## What carries over

- **Check links against the output, not the source.** Every one of these had
  been in the repository for weeks, in files that looked fine.
- **Test the awkward address, not only the easy one.** The base path is one
  string, and it has to be right in several hundred thousand places.
- **If a layout could belong to anyone, look at what you already own.** The
  column browser was sitting in Filer.
