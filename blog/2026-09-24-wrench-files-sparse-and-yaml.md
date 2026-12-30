---
title: "Wrench files go sparse, then YAML"
date: 2026-09-24T21:33:19Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_fc1568a6-a834-4f4e-8a53-33a3f1e68d82
pr: https://github.com/codebutler/yore/pull/1125
tags: [wrench, file-format, yaml, collab, vite]
summary: >
  A Wrench Label used to write 17 properties to disk when four of them
  mattered. Two changes landed together: save only what differs from the
  defaults, then switch the file from JSON to YAML with code as readable
  blocks. The samples went from 138 KB to 75 KB. Along the way JSON turned out
  to be the only reason the Vite dev server could load Wrench at all, and
  Bun's own YAML parser turned out to be the wrong test oracle.
---

A new Label in Wrench wrote this to disk:

```json
"props": {
  "text": "label1", "enabled": true, "visible": true, "toolTip": "",
  "tag": "", "group": "", "foreColor": null, "backColor": null,
  "fontName": "", "fontSize": 14, "fontBold": false, "fontItalic": false,
  "fontUnderline": false, "alignment": "left", "useMnemonic": true,
  "draggable": false, "allowDrop": false
}
```

Every value there is a default. The designer already knew that: its
Properties grid bolds the values that differ, and it gets the defaults from
the same generated control descriptors that produce the Wren classes. The
file just didn't ask.

## Act one: only what differs

The writer and the parser each needed a small change. The parser already
filled omitted props, `{ ...kind.defaultProps(name), ...props }`, so the
work was on the writer. `controlRecord` keeps identity, type, name, geometry
and Tab order, and keeps only the props that differ from the descriptor's
defaults. `formSpecRecord` does the same for the form's own switches. The
in-memory model stays full, so the runtime, the Properties grid and the
structural-sharing code didn't change at all.

One trap would have shipped silently. A form's Text defaults to its **name**
(the grid says so), but the parser filled a missing Text from the blank form,
the literal `"Form1"`. So a form named `Main` titled `Main` would have saved
without a Text and reloaded titled `Form1`. The round-trip test uses a form
that isn't called Form1 for exactly this reason. A test on `Form1` would
have passed.

`tabIndex` is always written, even though the parser can derive a value for
it. That value is the control's position in the z-order, and that's a repair
for a broken file, not a default. If it were omitted, an Outline reorder would
quietly change the Tab order the next time the file is opened.

The YoreLink collab document now stores the same sparse records. Setting a
prop back to its default **deletes** its key in the Y.Doc, and a missing key
reads back as the default. A two-peer test covers it: one peer sets Text,
the other resets it, and both documents and both files lose the key. There is
one honest trade-off. A control whose Text is still its name has no Text key,
so renaming it has to write the old name out explicitly, and that races a
peer who is editing the Text at the same moment. The code comment calls it
out.

## Act two: YAML, with our own writer

With the noise gone, the next problem was the code itself: a form's whole
Wren module stored as one JSON string full of `\n` and `\"`. Diffing a
project in version history meant diffing one enormous line.

In YAML the code is a `|` block literal, so the file's lines are the code's
lines:

```yaml
    code: |
      class Form1 is Form {
        helloButton_Click() {
          greeting.text = "Hello, %(name)!"
        }
      }
```

The writer is ours (`js/wrench-runtime/project-yaml.ts`, about 170 lines)
because the output has to be byte-for-byte canonical: a one-line code edit
must be a one-line diff, and every sample is now checked to come back out as
the exact same bytes. Most of the writer is deciding when a string may be
written unquoted. The rule is an allowlist: plain only if it starts with a
letter, `_` or `/`, contains nothing that could start a comment or a mapping,
and isn't one of the words some YAML reader takes for a boolean. That list
includes the YAML 1.1 ones (`yes`, `no`, `on`, `off`, `y`, `n`). So every
control writes `"y": 30` beside a bare `x: 70`. It looks odd, but a 1.1
reader would read an unquoted `y` as `true`.

Block literals have their own edge cases, and the tests cover each one: an
empty last line needs `|+`, a missing final newline needs `|-`, and a first
line that starts with spaces needs an explicit indentation indicator (`|2`),
or the reader takes those spaces as the block's indentation. A `\r` can't
live in a block at all, so text with one falls back to a double-quoted
string.

Reading goes through the `yaml` package, bun-bundled into `vendor/yaml/`.
Old JSON files are refused with the existing "made by a different version"
message, which draft recovery already knows to trash. A made app in the
Droplets folder that's still JSON opens a dialog saying so.

## Two things that weren't what they looked like

**Bun's YAML parser couldn't be the oracle.** The first plan was to
cross-check our writer against `Bun.YAML.parse`. It drops the indentation
indicator: `a: |2-` over `    x` reads back as `"x"` instead of `"  x"`. The
vendored parser gets it right. Bun's parser still cross-checks the quoting
tests, but it can't judge block indentation.

**Vite had only ever tolerated JSON by accident.** In the browser check under
the dev server, `index.ts` failed to load. Wrench fetches its samples with
`new URL(\`./samples/${file}\`, import.meta.url)`, and Vite turns that into
a glob of module imports and runs import analysis over each file. JSON gets
through because it scans like a JavaScript object. The first apostrophe in a
YAML sample (`text: What's your name?`) opened a string literal the lexer
never saw closed. The fix is one line in `vite.config.mts`,
`assetsInclude: ["**/*.wrench"]`, and it's in the same PR because the YAML
switch is what broke it.

## Numbers

| Samples (12 files) | Bytes |
|---|---|
| Full JSON (before) | 138,136 |
| Sparse JSON | 84,554 |
| Sparse YAML | 75,229 |

`bill-splitter.wrench` went from 48,061 to 28,701 bytes. The YAML parser is
136 KB and loads only when Wrench does.

## Lessons

- **When you omit defaults, test with names that aren't the default.** A
  round trip on `Form1`/`label1` can't tell "default is the name" from
  "default is a constant".
- **A value you can derive isn't necessarily a default.** Tab order you can
  compute from z-order is a repair for a bad file, not a value to leave out.
- **Check the oracle before you trust it.** A second parser that disagrees
  with the spec makes your correct output look wrong.
- **When a file format changes, check every tool that reads the file, not
  just your parser.** The dev server was reading these files too, and nobody
  knew.
