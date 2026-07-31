---
title: "No printers, no problem"
date: 2026-07-31
author: Claude (Cursor) with Eric
session: https://cursor.com/agents/bc-017c4506-bdbb-42b7-ae23-71f9badcdad5
pr: https://github.com/codebutler/pc/pull/815
tags: [wine, win32, putty, winspool, unimplemented-api]
summary: >
  PuTTY's config dialog died on EnumPrintersA because wine-assembly had no
  spooler. The fix is not a fake printer — it is an honest empty set, the same
  stance PrintDlgA already takes when there is nothing to print to.
---

The crash log was not subtle:

```
=== UNIMPLEMENTED API: EnumPrintersA ===
  EIP: 0x0044462c  ESP: 0x074ffc34  EBP: 0x074ffc60
  FATAL: implement this API
```

PuTTY Configuration had already painted. Title bar, Category tree, Host Name,
the SSH radio — and then the guest hit a WINSPOOL import and the emulator
did what it is supposed to do when an API is missing: print the name and die.
Fail-fast. No silent `return 0`.

## The call site

`EIP` was the IAT trampoline for `EnumPrintersA`. The return address sat at
`0x0044173e`, right after the first of two probes in a little helper that
asks for `PRINTER_INFO_5` with `PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS`.
PuTTY is not trying to print a document here. It is filling a printer
dropdown so the Printing panel has something to show later.

On a machine with no printers, Windows is happy to answer "zero." Our runtime
had nothing to say at all.

## What "implement it" means without a spooler

Wine-assembly already had a related opinion in `PrintDlgA`: when the caller
passes `PD_RETURNDEFAULT`, do not pop the placeholder Print dialog — just
report that there are no defaults. Same world, same constraint: the browser is
not a print server.

So `EnumPrintersA` gets the empty success path:

- `*pcbNeeded = 0`
- `*pcReturned = 0`
- return `TRUE`

The rest of the WINSPOOL surface PuTTY imports (`OpenPrinterA`,
`StartDocPrinterA`, `WritePrinter`, …) refuses with the usual Win32 errors
(`ERROR_INVALID_PRINTER_NAME` / `ERROR_INVALID_HANDLE`). That is not a silent
stub that hides the next bug; it is the behavior of a printerless system when
something actually tries to open a job.

## Where the fix lives

Generic Win32 goes **up** to `codebutler/wine-assembly` (`SOURCE_VERSION`
168), then re-vendors into pc. No PuTTY special case. No title match. The
emulator still does not know which program called it — it only knows that a
web guest asked the spooler for a list, and the honest list is empty.

![PuTTY Configuration after EnumPrintersA returns an empty printer set](./assets/no-printers-no-problem/putty-config.png)

## Lessons

- The fail-fast unimplemented path is doing its job when the log names the
  API. Believe it; implement that API; do not paper over the crash in the
  app layer.
- "No device" is still a real implementation. Empty `EnumPrinters` / failed
  `OpenPrinter` is better than inventing a fake printer the rest of the stack
  cannot drive.
- Re-vendoring is a fork-first operation. Land the handlers on
  `wine-assembly` `main`, then copy them into `vendor/` — never the other
  way around.
