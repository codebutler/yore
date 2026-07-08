import capstone
BASE=0x100000
data=open('heap.bin','rb').read()
def rd32(a):
    o=a-BASE; return int.from_bytes(data[o:o+4],'big')
WA=0x13a5f0
vt8=rd32(WA+8)
print(f"workarea={WA:06x}  *(wa+8) voice-table={vt8:06x}")
if BASE<=vt8<BASE+len(data):
    print("voice-method table entries:")
    for off in range(0,0x40,4):
        v=rd32(vt8+off)
        mark=' <-- +0x14 (generate)' if off==0x14 else ''
        print(f"  +{off:02x}: {v:06x}{mark}")
    m14=rd32(vt8+0x14)
    md=capstone.Cs(capstone.CS_ARCH_M68K, capstone.CS_MODE_M68K_040)
    print(f"\n===== voice generate @ {m14:06x} =====")
    if BASE<=m14<BASE+len(data):
        c=0
        for insn in md.disasm(data[m14-BASE:m14-BASE+90*6], m14):
            print(f"  {insn.address:06x}: {insn.mnemonic:9} {insn.op_str}"); c+=1
            if c>=90: break
    else:
        print("  (m14 outside heap dump!)")
else:
    print("voice-table outside heap dump")
