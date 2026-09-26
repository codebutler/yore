# Help's Wren section — sources, license, conventions

The pages under `docs/wren/` are the Wren section of the Help app
(`apps/help/`). Two kinds live here:

- **Adapted from Wren's own documentation** — `guide/*.md` (the language
  guide) and `core/*.md` (core library descriptions). Wren's docs are
  © 2013-2021 Robert Nystrom and Wren Contributors, MIT license (`LICENSE`
  here, and the pristine originals in `vendor/wren-docs/`, fetched from the
  codebutler/wren fork at the commit pc's VM is built from). The adaptations
  are rewritten in pc's voice, trimmed to what our embedding supports, and
  annotated where pc differs. Help adds an attribution footer to every
  adapted page.
- **Written for pc** — `index.md` (the section overview) and `desktop/*.md`
  (the Desktop Library: VFS, Dialog, App, Bus, …).

## Conventions

**Code examples run.** Every ` ```wren ` block is executed by
`apps/help/wren-examples.test.ts` in a fresh VM with pc's stdlib loaded —
the same VM Scribe gives you. So:

- A block must run on its own (fresh VM each time): declare what it uses.
- Don't declare a top-level name the stdlib already takes: its classes
  (`JSON`, `Ensure`, `Runtime`, `Files`, `Dialog`, `Clipboard`, `Time`, `Apps`,
  `AppWindow`, `Bus`, `FolderAction`, `Error`, `ArgumentError`, `Host`, and the
  JSON library's `Token`, `Helper`, `HEX_CHARS`), or a scriptable app's class
  (`Text`, `Clock`, `Calc`, `Mail`, `Tasks`, `Wrench`, … — the full list is
  `Meta.getModuleVariables("main")` in Scribe).
- Don't start a block with `#!/`: a first line beginning `#!/` is read as a
  shebang and dropped. (A line-1 `#!name` runtime attribute is fine.)
- `//> text` states expected output. If a block has any, its printed lines
  must equal them exactly, in order. Put it at the end of the printing line
  (`System.print(1 + 2) //> 3`), or on its own line after it for multi-line
  output.
- ` ```wren error ` marks an example that must fail (compile or runtime
  error); `//! text` names text the error message must contain.
- ` ```text ` is for grammar and non-runnable illustration only — keep it
  rare. A fragment that could be made runnable should be.
- Desktop examples talk to an in-memory desktop in the test (see
  `fakeDesktop()` there): `/Home/Documents/hello.txt` holds
  `Hello from the VFS`, `Dialog.prompt` answers `Ada` (or its default),
  `Dialog.confirm` answers `true`, `Time.now` is `1700000000000`, the
  clipboard holds `copied text`, and `Apps` knows `calc` (running, one window
  titled `Calc`; its `display` verb answers `42`) and `text`. `Files.readBlob`
  and `Files.writeBin` use an in-memory byte store where
  `/Home/Pictures/cat.png` holds a 16-byte PNG header.

**Class pages are keyed by signature.** `core/<class>.md` and
`desktop/<class>.md` start with `# Title` and an intro, then one
`### signature` section per member, in reading order. Headings use parameter
names (`### atan(x)`, `### [index]=(value)`, `### +(other)`); a static member
is class-qualified (`### Num.fromString(value)`, `### List.new()`). Help
generates the member LIST from source and joins these descriptions to it;
`apps/help/wren-ref.test.ts` fails when a member has no section, or a
section names a member that does not exist.

**Links** between Help pages use `help://` values: `help://wren:guide:<slug>`,
`help://wren:core:<Class>`, `help://wren:model:wrench:<Class>`,
`help://scripting-ref`, and the Reference's `help://ref:<module>` /
`help://ref:<module>:<Class>` (`help://ref:system/files`,
`help://ref:std/signal:Signal`; module ids follow the Wren module path rule).
