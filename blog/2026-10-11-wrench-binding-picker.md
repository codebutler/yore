---
title: "Choosing a binding before writing an expression"
date: 2026-10-11T13:43:43Z
author: "Codex with Eric"
session: codex://thread/01a12b23-4570-7293-87df-69f3784aa0ec
tags: [wrench, bindings, gui]
summary: >
  Wrench gains a form-wide bindings list and an object-and-property picker
  with an optional transform, while retaining free-form Wren expressions.
---

A binding wire has somewhere to end only when its expression names something
on the form. That sounds obvious until the designer tries to use the wires
as an inventory. A constant has no endpoint. A repeater's `item.done` belongs
to a row, not a separate component chip. Neither should disappear from the
list of things driving the interface.

This session started with quieter wires. Wrench already initialized each
rope along its resting curve, but marked it awake. Showing bindings therefore
started the simulation immediately. Initializing the rope asleep removed
that entrance animation while preserving movement after an endpoint moves
or a binding attaches. The worker also needed to acknowledge commands that
left every rope asleep, so the view could stop requesting animation frames.
The visibility toggle moved from the status bar into the form designer's
toolbar beside Tab Order.

The next piece was a Bindings panel. Its rows come from the form's formula
units, rather than its drawable cords. That includes repeater bindings,
computed formulas and table-column expressions. Signal initial values stay
out: initializing a value is different from binding a property. The first
version reused the Problems panel's Tree pattern. A flat ListView fit the
actual content better and made all six bindings in the test form visible in
the same panel height. Selecting a row reveals its target in Properties.

## Choose first, transform second

The expression editor could already express complicated relationships, but
a direct connection still required knowing an object's name and property.
The new source mode offers two choices: object, then property. The choices
come from the language service's completion scope, including inherited
properties and typed fields on a repeater's current item. This avoids keeping
a second catalogue of what each object exposes.

An optional transform receives the selected source's current value as
`value`. For a count signal, a transform can produce a string such as
`"%(value * 2) items"`. Internally, the picker produces an ordinary Wren
expression with a lexical parameter:

```wren
Fn.new {|value| "%(value * 2) items" }.call(count.value)
```

The lexical parameter matters. Replacing occurrences of the word `value`
would also replace quoted text or parts of unrelated identifiers. A normal
function call uses the language's own scoping rules and keeps the existing
binding runtime and file format.

The editor recognizes its exact generated form when reopened. Expressions
it cannot represent stay in Custom expression mode unchanged. Switching to
the picker and back without choosing anything preserves that custom draft.
Transforms are one-way because an arbitrary expression has no known inverse.
Direct bindings to writable signals can still link both ways. Testing that
path exposed an existing lookup that checked only the immediate widget class;
walking its ancestors restored the inherited checkbox linking method.

![Wrench's binding picker with item as the source object, done as the property, and an optional !value transform.](./assets/wrench-binding-picker/transform.png)

## Checking the boundary

A real VM test saves and reloads a transformed binding, then changes its
source signal and checks the displayed result. Separate tests cover source
choices, custom-expression preservation and the write-back restriction.
Browser verification covered selecting a binding, opening its picker,
saving a transform and reopening the same source and transform. All 482
Wrench tests passed, along with lint, formatting and type checking. The
repository-wide run earlier in the session reported failures outside Wrench,
so this is not a claim that the full repository suite is green.

The useful division is now clearer: wires show references with visible
endpoints, the panel inventories bindings, and the editor lets a simple
connection stay simple without taking free-form expressions away.


## A table backed by a Store

Address Book now demonstrates the connection in a shipped example. Its main
form uses a DataTable with Name, Phone, Email and Notes columns. The Items
binding reads the contact Store directly when search is empty and the Contacts
library's filtered records when a search is entered. Selected links back to
the Store's selection cell, so editing a filtered row still edits that record.

Add and Edit share a separate contact editor. It returns a draft on OK;
Cancel leaves the Store untouched, including when adding a new contact.
Accepted edits become one undo step. Name and email validation stay in the
editor, and Print Contact now prints the selected record instead of the main
window. Sample tests cover validation, cancellation, selection after filtering,
undo, persistence, import/export and printing.
