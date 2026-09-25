# DOSBox

An MS-DOS emulator compiled to WebAssembly. It boots straight to a
`C:\>` prompt on a virtual disk, so you can run old DOS programs.

## Running programs

Type DOS commands at the prompt just like a real PC. Run an executable by
typing its name and pressing `Enter`.

You can also open DOS files directly:

- Double-click an `.exe`, `.com`, or `.bat` file in Filer — it is mounted
  onto `C:` and run automatically.
- Use **Open With ▸ DOSBox** on a `.zip` archive to extract its contents
  onto `C:` and drop to the prompt.

## Notes

- Click the window to give it keyboard focus; the emulator captures keys
  while focused.
- The virtual disk is for this session — anything you copy in is not
  saved to your Home folder.
