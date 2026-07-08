import capstone
BASE=0x100000
data=open('heap.bin','rb').read()
md=capstone.Cs(capstone.CS_ARCH_M68K, capstone.CS_MODE_M68K_040)
TARGETS={0x10a928:'LoadNextFrame',0x107b2c:'TriggerSynth',0x107bc0:'Synth',
         0x1083cc:'ComputeFrame',0x10e0f8:'DSP',0x10b492:'ResetFrame',0x119ec:'cb2'}
lo,hi=0x102000,0x110000
callers={}
for start in range(lo,lo+2):  # try 2 alignments
    off=start-BASE
    for insn in md.disasm(data[off:hi-BASE], start):
        if insn.mnemonic in ('jsr','bsr'):
            op=insn.op_str
            for t,name in TARGETS.items():
                if f'${t:x}' in op:
                    callers.setdefault(name,set()).add(insn.address)
for name in TARGETS.values():
    s=sorted(callers.get(name,[]))
    print(f"{name}: {len(s)} callers -> " + ' '.join(f'{a:06x}' for a in s))
