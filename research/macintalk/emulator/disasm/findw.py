import capstone
BASE=0x100000
data=open('heap.bin','rb').read()
md=capstone.Cs(capstone.CS_ARCH_M68K, capstone.CS_MODE_M68K_040)
def disas1(addr):
    o=addr-BASE
    if o<0 or o+12>len(data): return None
    for insn in md.disasm(data[o:o+12], addr): return insn
    return None
for tgt in (0x5c36,0x56b6,0x56b8,0x569a):
    hi,lo=(tgt>>8)&0xff,tgt&0xff
    seen=set(); rows=[]
    i=0
    while True:
        j=data.find(bytes([hi,lo]),i)
        if j<0: break
        i=j+1
        for back in (2,4,6,8,10):
            ins=disas1(BASE+j-back)
            if not ins or not (ins.address<=BASE+j<ins.address+ins.size): continue
            tok=f'${tgt:04x}'
            if tok not in ins.op_str: continue
            dest=ins.op_str.split(',')[-1].strip()
            w = dest.startswith(f'${tgt:04x}(') or (ins.mnemonic in('clr','st') and tok in dest)
            k=(ins.address,ins.op_str)
            if k in seen: break
            seen.add(k); rows.append((ins.address,ins.mnemonic,ins.op_str,'W' if w else 'r')); break
    print(f"\n=== ${tgt:04x}: ===")
    for a,m,o,w in sorted(rows): print(f"  [{w}] {a:06x}: {m:9} {o}")
