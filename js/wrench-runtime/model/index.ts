// Every Wrench binding descriptor, parents first: what the prelude emits,
// what runtime.ts and test-run.ts dispatch, what SIGNATURES.md, Help's
// Wrench Object Model and the code editor's completions read. Pure.

import { CONTROL_TYPES } from "../controls/registry.ts";
import { Control, VisualControl } from "./control.ts";
import { EVENT_VALUES } from "./events.ts";
import { Form } from "./form.ts";
import { Align, Color, Program, Screen } from "./library.ts";
import { Menu } from "./menu.ts";
import { PrintDocument, Printer } from "./printer.ts";

export const WRENCH_DESCRIPTORS = [
  ...EVENT_VALUES,
  Control,
  VisualControl,
  ...CONTROL_TYPES.map((t) => t.desc),
  Form,
  Menu,
  Program,
  Screen,
  Color,
  Align,
  PrintDocument,
  Printer,
] as const;
