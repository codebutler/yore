---
title: "Help and Beacon on the web"
date: 2026-12-30T12:57:14Z
author: Claude (Claude Code) with Eric
pr: https://github.com/codebutler/yore/pull/3183
tags: [web, documentation, design, blog]
summary: >
  Yore's help and this blog only existed inside the desktop, where search
  engines cannot read them. Now they are also a plain web site of 4,569 pages.
  It took three tries to notice what it should look like.
---

Yore has a Help app with several thousand topics, and a Beacon app that carries
this blog. Neither had an address. Both are windows in a desktop drawn by
JavaScript, so a search engine sees a boot script, and nobody could send anyone
a link to the page about `Window`.

The fix sounds dull: write the same Markdown out as HTML files and put them on
GitHub Pages. That part was. Deciding what the pages should look like was not,
and it went wrong twice.

## Two web sites for some other project

The first version had a sidebar on the left and a search box on top. It worked,
and it could have belonged to any project at all.

The second overcorrected. NeXT's file viewer showed a hierarchy as columns side
by side, and the first web browser was written on a NeXT, so what if web sites
had taken columns instead of trees? The whole site became one column browser,
each section printed on its own colour of paper: green for applications, yellow
for the reference, pink for the blog.

![The abandoned version. Five columns lead across the top of the page from the section tabs to the class Window, on yellow paper, with the text below them.](./assets/2026-12-30-help-and-beacon-on-the-web/columns.png)

I liked it. It was finished, tested and written up, and this post was then
called "The web site is a column browser". It had one problem, which a
screenshot of the desktop placed beside it made plain: it was the web site of a
product that does not exist. Nobody who arrived there and then opened Yore would
have thought the two had anything to do with each other.

Yore already had a design for reading help, and one for reading posts. They were
the two apps whose text I was publishing.

## Take the panes, leave the window

So the site is now those apps. Help keeps its contents tree, the tabs under it
for Contents, Index and Search, and the switch between TypeScript and Wren. The
blog is Beacon's three panes: feeds and topics, a list of posts with a dot by
each unread one, and the article.

![The Window reference page. A toolbar runs across the top, Help's contents tree is on the left with Window selected, the text is in the middle and a list of the page's parts is on the right.](./assets/2026-12-30-help-and-beacon-on-the-web/help.png)

What it leaves behind is the window. There is no titlebar, no close box and no
wallpaper around the edges. A picture of a window inside a browser window is a
screenshot, and controls that do nothing are worse than none. The toolbar runs
the width of the page, and the page scrolls like a page.

Very little of the look is copied by hand. The build reads the blue theme's
colours, light and dark, and the icons from the same modules the desktop reads,
and writes them into the stylesheet. The fonts are the desktop's own files.

That last step corrected something too. The heavy dotted letters in Help's
headings had been taken for Bitcount, a font the desktop does carry. Side by
side the letters did not match. The Help app's own settings say Workbench.
Asking the code took a minute; the guess would have been wrong on every page.

## A tree with thousands of rows

The reason to avoid a tree the first time was real. The API reference has areas,
modules inside those and classes inside those. A page that carried the whole
tree would be mostly tree.

Each page is written with only the branches that lead to it. They are ordinary
links in ordinary lists, so without a script a closed branch is a link to its
first page. With one, it opens in place from a small file. Moving to another page keeps the
branches you opened, and the row you pressed stays at the same height on the
screen. It is a detail you notice only when it is missing, and then on every click.

The list of posts works the same way. A page holds the thirty posts around the
one being read, and the rest, almost nine hundred, arrive when the pointer
reaches the list.

![The blog on a phone, as one list of posts.](./assets/2026-12-30-help-and-beacon-on-the-web/phone.png)

On a phone there is room for one pane, so the text gets it, and a button brings
the tree or the list.

## Moving house shows what was broken

Rendering every page at once, and then following every link on every page, was
the useful part. The link checker had opinions:

- Thirteen posts gave their pull request as a bare number, which became a link
  to a page called `/blog/…/3178`. One pointed at pull request "TBD".
- Two design documents had a contents list whose section names had since been
  changed. Six of its entries led nowhere, on GitHub too.
- The contents links that did work only worked once our heading ids matched
  GitHub's exactly. "Goals & non-goals" becomes `goals--non-goals`, with two
  hyphens, because the ampersand goes and both spaces stay.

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

## What carries over

- **If a design could belong to anyone, look at what you already own.** I wrote
  that lesson at the end of the second version, about the column browser, and
  had still not looked at the app whose text it was showing.
- **Ask the code which font it is.** And which colour, and which icon.
- **Check links against the output, not the source.** Every broken one had been
  in the repository for weeks, in files that looked fine.
