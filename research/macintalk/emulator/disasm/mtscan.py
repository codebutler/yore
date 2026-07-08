import capstone
BASE=0x100000
data=open('heap.bin','rb').read()
md=capstone.Cs(capstone.CS_ARCH_M68K, capstone.CS_MODE_M68K_040)
TARGETS=[0x5c3c,0x5e4e,0x5746,0x574a,0x574e,0x5752]
def disas1(addr):
    off=addr-BASE
    if off<0 or off+12>len(data): return None
    for insn in md.disasm(data[off:off+12], addr):
        return insn
    return None
for tgt in TARGETS:
    hi,lo=(tgt>>8)&0xff,tgt&0xff
    seen=set(); rows=[]
    i=0
    while True:
        j=data.find(bytes([hi,lo]),i)
        if j<0: break
        i=j+1
        for back in (2,4,6,8,10,12):
            ins=disas1(BASE+j-back)
            if not ins: continue
            if not (ins.address <= BASE+j < ins.address+ins.size): continue
            tok=f'${tgt:04x}'
            if tok not in ins.op_str: continue
            dest=ins.op_str.split(',')[-1].strip()
            is_write = dest.startswith(f'${tgt:04x}(') or (ins.mnemonic in ('clr','st') and tok in dest)
            key=(ins.address,ins.mnemonic,ins.op_str)
            if key in seen: continue
            seen.add(key); rows.append((ins.address,ins.mnemonic,ins.op_str,'W' if is_write else 'r'))
            break
    print(f"\n=== ${tgt:04x}: {len(rows)} decoded refs ===")
    for a,m,o,w in sorted(rows): print(f"  [{w}] {a:06x}: {m:9} {o}")
