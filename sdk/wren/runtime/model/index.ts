// Every Wrench binding descriptor, parents first: what the prelude emits,
// what runtime.ts and test-run.ts dispatch, what SIGNATURES.md, Help's
// Wrench Object Model and the code editor's completions read. Pure.

import { EVENT_VALUES } from "./events.ts";
import { Form } from "./form.ts";
import { Program, Screen } from "./library.ts";
import { Menu } from "./menu.ts";
import { PrintDocument, Printer } from "./printer.ts";

export const WRENCH_DESCRIPTORS = [
  ...EVENT_VALUES,
  Form,
  Menu,
  Program,
  Screen,
  PrintDocument,
  Printer,
] as const;
