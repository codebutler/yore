#!/usr/bin/env python3
"""Enumerate the Mac Toolbox A-traps a MacinTalk engine calls.

Disassembles every CODE resource (M68K, via capstone) in a resource fork and
collects line-1010 trap words (0xA000-0xAFFF). The resulting set IS the exact
Toolbox subset the Path-A harness must implement (HANDOFF.md §4 step 2).

Usage: python3 atrap-sweep.py "MacinTalk 3"   # .rsrc or raw resource fork
Deps:  pip install rsrcfork capstone
"""
import sys, collections
import rsrcfork
from capstone import Cs, CS_ARCH_M68K, CS_MODE_M68K_000

# A few common traps for readability; extend from Inside Macintosh / trap
# tables as needed. Toolbox traps are 0xA800-0xABFF; OS traps 0xA000-0xA7FF.
KNOWN = {
    0xA9C8: "_StopAlert?", 0xA11E: "NewPtr", 0xA122: "NewHandle",
    0xA01F: "DisposePtr", 0xA023: "DisposeHandle", 0xA029: "HLock",
    0xA02A: "HUnlock", 0xA02E: "BlockMove", 0xA994: "CurResFile",
    0xA9A0: "GetResource", 0xA99C: "Get1Resource?", 0xA992: "DetachResource",
    0xA9A3: "ReleaseResource", 0xA1AD: "Gestalt",
}

def sweep(path):
    md = Cs(CS_ARCH_M68K, CS_MODE_M68K_000)
    traps = collections.Counter()
    code_resources = 0
    with rsrcfork.open(path) as rf:
        for typ, ress in rf.items():
            if typ != b"CODE":
                continue
            for rid, res in ress.items():
                code_resources += 1
                data = res.data
                # CODE segments start with a small header before code; just
                # scan the whole blob — capstone resyncs, and we only care
                # about which Axxx words appear.
                for insn in md.disasm(data, 0):
                    op = insn.bytes
                    if len(op) >= 2 and (op[0] & 0xF0) == 0xA0:
                        word = (op[0] << 8) | op[1]
                        traps[word] += 1
    return traps, code_resources

def main(argv):
    if len(argv) < 2:
        print(__doc__); return 2
    for path in argv[1:]:
        traps, n = sweep(path)
        print(f"\n== {path} ==  ({n} CODE resources, {len(traps)} distinct A-traps)")
        for word, count in sorted(traps.items()):
            print(f"  0x{word:04X}  x{count:<4}  {KNOWN.get(word,'?')}")
    return 0

if __name__ == "__main__":
    sys.exit(main(sys.argv))
