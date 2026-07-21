# wine-runtime — Visual C++ 6.0 / MFC 4.2 usermode runtime DLLs

The classic Win9x/NT4-era C/C++/MFC runtime libraries that `wine-assembly` apps
(mspaint, wordpad, and other MFC/VB6 programs) import at load time. The
interpreter implements the Win32 **core** (kernel32/user32/gdi32/…) natively but
treats these shipped runtime libraries as ordinary DLLs a program brings with
it. When an exe imports one and it isn't sitting next to the exe, the
bundled-runtime fallback in `js/apps/wine/wine-common.ts` + `worker/guest-main.ts` (`NEEDS_DLL_FILE` +
`loadBundledRuntimeDll`) serves it from here.

## Provenance

Source and extraction recipe are winetricks' [`vcrun6`] verb, verbatim —
Microsoft's own redistributable self-extractor, pinned by sha256:

- **URL:** `https://download.microsoft.com/download/vc60pro/Update/2/W9XNT4/EN-US/VC6RedistSetup_deu.exe`
- **sha256:** `c2eb91d9c4448d50e46a32fecbcc3b418706d002beab9b5f4981de552098cee7`
- **Publisher:** Microsoft (Visual C++ 6.0 SP4 redistributable, 2000)

The outer setup wrapper contains an inner `vcredist.exe` cabinet; both layers
are unpacked with `cabextract` (no Wine required). See `fetch.sh`.

[`vcrun6`]: https://github.com/Winetricks/winetricks — `load_vcrun6` / `winetricks_vcrun6_helper`

## Refresh

Re-run `bash fetch.sh` (needs `curl` + `cabextract`). Do **not** hand-edit the
`.dll` artifacts — they are extracted verbatim from the pinned redistributable.

## Vendored artifacts

| File | Version | Bytes | sha256 |
|---|---|---|---|
| `mfc42.dll` | 6.00.8665.0 | 995,383 | `ec63a85030c60716acdcf060abfaa95a6a3528631622fa60e7d17fbea2f751f9` |
| `mfc42u.dll` | 6.00.8665.0 | 995,384 | `5b3b68bb88be968a0c7c24887b437fac6d9081671b8d8376482168383ca30b8b` |
| `msvcp60.dll` | 6.00.8168.0 | 401,462 | `2b6b93c2d66969eb00258e2b5ad6172decebada096e3b1b077a3380c80e4a072` |
| `msvcrt.dll` | 6.00.8797.0 | 278,581 | `887eb5ce93edb7192ca3e9220f07f9ca0f94db02af5862ebcbdfcb852db99fd1` |
| `msvcirt.dll` | 6.00.8168.0 | 77,878 | `647f7534aaaedffa93534e4cb9b24bfcf91524828ff0364d88973be58139e255` |
| `oleaut32.dll` | 2.40.4275 | 598,288 | `baeb2f7c1b8be56738d34e1d1ddf8e0eebd3a633215dc1575e14656be38b939d` |
| `olepro32.dll` | 5.0.4275 | 164,112 | `789c3c45eda1749bd939f4a96616e1e9ef1b7dcc62a2889f65088954c64d0938` |
| `comcat.dll` | 4.71 | 22,288 | `96d04cdfaf4f4d7b8722b139a15074975d4c244302f78034b7be65df1a92fd03` |
| `asycfilt.dll` | 2.40.4275 | 147,728 | `de83c9d9203050b40c098e4143ef8f577aa90016c7a64d4f2931b57a4c43e566` |

`msvcrt.dll` here is byte-identical to the copy the upstream wine-assembly demo
site already serves — same VC6 redistributable origin.

## Scope — why only these

Winetricks knows ~329 DLL verbs; almost none belong here. Excluded on purpose:
GPU/Vulkan wrappers (dxvk, vkd3d, galliumnine) that need real Wine + a GPU;
COM/CLR/Media-Foundation-heavy DLLs (.NET, msxml, mf, IE, WMP) the interpreter
can't run; and proprietary third-party binaries (Apple QuickTime, RAD binkw32,
Intel Indeo, Nvidia PhysX, …) with no redistribution rights. Only the VC6
usermode set — self-contained, depending only on the implemented Win32 core or
each other — actually loads in the interpreter. Add another verb's DLLs the same
way (via `fetch.sh`) only when a real app needs it.

## License

Microsoft redistributable runtime, redistributable under Microsoft's VC6 redist
terms (the same basis winetricks and every Wine prefix rely on). Not covered by
this repository's own license.
