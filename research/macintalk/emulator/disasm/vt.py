BASE=0x100000
data=open('heap.bin','rb').read()
def rd32(a):
    o=a-BASE
    if o<0 or o+4>len(data): return None
    return int.from_bytes(data[o:o+4],'big')
VT=0x13a2d4
print(f"vtable={VT:06x}  (span used offsets)")
for off in range(0,0x120,4):
    v=rd32(VT+off)
    if v is None: 
        print(f"  +{off:02x}: <outside dump>"); continue
    note=''
    if off==0x08: note=' voice-state ptr? (used as *(vt+8)... actually *(wa+8)=vt)'
    if off==0x0c: note=' voice+0xc'
    if off==0x10: note=' voice sample-gen'
    if off==0x14: note=' voice param-feed'
    if off==0xd8: note=' <-- LETTER-TO-SOUND'
    if off==0x40: note=' Synth'
    if off==0x70: note=' generate'
    inrange = 'STUB' if (v and 0x10000<=v<0x13000) else ('HEAP' if (v and 0x100000<=v<0x140000) else '')
    print(f"  +{off:02x}: {v:08x} {inrange}{note}")
