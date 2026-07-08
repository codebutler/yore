BASE=0x100000
data=open('heap.bin','rb').read()
def rd32(a):
    o=a-BASE
    if o<0 or o+4>len(data): return None
    return int.from_bytes(data[o:o+4],'big')
CH=0x13a3bc; WA=0x13a5f0
print(f"channel  0x{CH:06x}: [0]={rd32(CH):08x}  +ac(->wa)={rd32(CH+0xac):06x} +b0(vtable)={rd32(CH+0xb0):06x}")
print(f"workarea 0x{WA:06x}: [0]={rd32(WA):08x}  +8={rd32(WA+8):06x}")
# search: which addresses hold the magic 0x12345678?
i=0; hits=[]
mg=b'\x12\x34\x56\x78'
while True:
    j=data.find(mg,i)
    if j<0: break
    hits.append(BASE+j); i=j+1
print(f"\n0x12345678 appears at {len(hits)} addrs:", ' '.join(f'{a:06x}' for a in hits[:20]))
# relationship to channel/workarea
for a in hits[:20]:
    rels=[]
    if CH<=a<=CH+0x200: rels.append(f'chan+{a-CH:#x}')
    if WA<=a<=WA+0x200: rels.append(f'wa+{a-WA:#x}')
    if rels: print(f"  {a:06x}: {rels}")
