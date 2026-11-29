"""Stage a Darwin ScriptC runtime pack with ICU code and data linked into the executable."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile


def artifact(root, path):
    with path.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"path": str(path.relative_to(root)), "size": path.stat().st_size, "sha256": checksum}


def stage(checkout, output, icu, clang):
    original = checkout / "packages/runtime-darwin-arm64"
    source = checkout / "packages/runtime/src"
    if '#define U_ICU_VERSION "78.3"' not in (icu / "include/unicode/uvernum.h").read_text():
        raise ValueError("This compiler revision uses ICU 78.3")
    manifest = json.loads((original / "runtime-pack.json").read_text())
    sdk = subprocess.check_output(["xcrun", "--sdk", "macosx", "--show-sdk-path"], text=True).strip()
    if output.exists():
        raise FileExistsError(output)
    if output.is_relative_to(original):
        raise ValueError("Choose an output directory outside the source runtime pack")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        pack = Path(temp) / "pack"
        shutil.copytree(original / "artifacts", pack / "artifacts")
        shutil.copy2(original / "package.json", pack)
        for flavor_name, flavor in manifest["flavors"].items():
            grapheme = next(unit for unit in flavor["runtime_units"] if unit["source"] == "scr_grapheme.c")
            variants = []
            for variant in grapheme["variants"]:
                defines = variant["defines"]
                # The base pack may deduplicate grapheme objects across build flavors.
                # Intl uses the flavor's defines, so give each variant its own destination.
                obj = pack / "artifacts" / flavor_name / "runtime" / variant["id"] / "scr_intl.o"
                obj.parent.mkdir(parents=True, exist_ok=True)
                subprocess.run([
                    clang, "-isysroot", sdk, "-target", manifest["target"]["llvm_triple"],
                    "-std=c11", "-pthread", "-fno-math-errno", "-fno-strict-aliasing",
                    "-fstack-protector-strong", "-Wno-deprecated-declarations", flavor["optimization"],
                    *["-D" + flag for flag in defines], "-I", source, "-I", icu / "include",
                    "-c", source / "scr_intl.c", "-o", obj,
                ], check=True)
                variants.append({**variant, **artifact(pack, obj)})
            flavor["runtime_units"].append({"source": "scr_intl.c", "predicate": "intl", "variants": variants})
        archive = pack / "artifacts/vendor/icu/libscriptc-icu.a"
        archive.parent.mkdir(parents=True)
        subprocess.run([
            "/usr/bin/libtool", "-static", "-o", archive,
            *[icu / "lib" / name for name in ("libicui18n.a", "libicuuc.a", "libicudata.a")],
        ], check=True)
        manifest["archives"].append({"id": "icu", "predicate": "intl", **artifact(pack, archive)})
        manifest["system_libraries"].append({"name": "c++", "predicate": "intl"})
        license_file = pack / "artifacts/licenses/icu.txt"
        shutil.copyfile(icu / "share/icu/78.3/LICENSE", license_file)
        manifest["licenses"].append({"path": str(license_file.relative_to(pack)), "license": "Unicode-3.0"})
        (pack / "runtime-pack.json").write_text(json.dumps(manifest, indent=2) + "\n")
        pack.rename(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path, help="built ScriptC source checkout")
    parser.add_argument("output", type=Path, help="new runtime pack directory")
    parser.add_argument("--icu", type=Path, required=True, help="ICU 78.3 install prefix")
    parser.add_argument("--clang", type=Path, required=True, help="LLVM 22 clang executable")
    args = parser.parse_args()
    stage(args.checkout.resolve(), args.output.resolve(), args.icu.resolve(), args.clang.resolve())
