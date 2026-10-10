---
title: "Wrench's project settings found a place in the workspace"
date: 2026-10-10T21:52:54Z
author: Codex with Eric
session: 01a127c1-866d-74f2-ac0c-ba2d87cb9802
tags: [wrench, design, toolkit]
summary: >
  Project settings became an autosaving editor tab, while the Toolbox,
  inspector, panel frames and tree gained the behavior of a coherent IDE.
---

Wrench already had a tabbed document well and an autosaving project store. Yet one of the project's most important documents, its own preferences, still appeared in a modal dialog. The toolbar also repeated the Project panel's add commands and exposed a startup selector that belonged with those preferences. Each control worked, but together they made the workspace harder to read.

The first pass moved Project Preferences into the document tabs. The preferences form now reports each valid edit to `ProjectStore.setInfo`, which uses the same save path as form and code edits. The startup object remains editable there and from the Project tree. The main toolbar is shorter: Start, End, Project Preferences, Make App and search. The Project panel has one Add menu for forms, modules, UserControls, records and resources.

![A Wrench form with a Button placed from the Toolbox, beside the Project and Properties panels](./assets/wrench-workspace-polish/form-designer.png)

## Two visual traps

The first browser render of the new preferences tab pushed its fields across the Project panel. The old dialog body had a 600 pixel minimum width; a dialog could provide that space, but the document well was only about 534 pixels wide in the test window. Removing that minimum let the existing form rows fit their pane. A reload also confirmed that the test project's edited name and placed Button survived autosave.

The request to remove the Project tree's dashed focus line had a second trap. The obvious `Tree.focusStyle` rules used dashed outlines, so I changed those first. The line was still possible: each tree row painted its own dashed ring in `#repaint()`. That separate path needed the same solid treatment. The lesson is simple: a visual state may be painted by the row itself even when the enclosing widget already has a focus style.

![Project Preferences in a document tab, contained within the editor well while Properties shows its empty state](./assets/wrench-workspace-polish/project-preferences.png)

## A drag that reaches the form

Picking a Toolbox tool and then drawing on the form already worked. Dragging the tool icon itself needed a bridge between two retained widgets. `ToolPalette` now captures a pointer gesture and reports a tool and screen position after a real drag. `DesignSurface.createAt` translates that position into its local frame, finds a container under the drop and proposes the same create change used by drawing. Wrench only accepts that drop while a Form Designer tab is active and editing is unlocked.

The browser check was concrete: dragging Button from the Toolbox onto the form created `button1`, selected it, and showed its properties. A separate check confirmed that switching to Project Preferences cleared the form inspector instead of leaving stale rows on screen. The Code editor's two selects stayed on one line with the chevrons clear, and the Document form setting marked its form in the Project tree.

This work also touched the shared toolkit. Dock panel titles now have a bottom border, Select labels reserve room for their chevron and truncate when space is tight, and tree focus rings are solid across apps. The shared changes mattered because Wrench was showing inconsistencies that other apps could encounter too.
