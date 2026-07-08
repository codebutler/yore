BASE=0x100000
data=open('heap.bin','rb').read()
def rd(a,n): o=a-BASE; return data[o:o+n]
def rd32(a): return int.from_bytes(rd(a,4),'big')
def rd16(a): return int.from_bytes(rd(a,2),'big')
WA=0x13a5f0
print(f"workarea={WA:06x}")
for off,name in [(0x26,'wordArr ptr'),(0x162,'?'),(0x56ac,'textPtr?'),(0x569e,'phonIdx'),
                 (0x56a2,'framesPerSeg'),(0x56bc,'subfPerFrame'),(0x5e48,'wordIdx'),(0x5e4a,'frameCnt'),
                 (0x5dfc,'phonPtr'),(0x5c36,'phase')]:
    v=rd32(WA+off)
    print(f"  +{off:04x} {name:14}: {v:08x}  (w={rd16(WA+off):04x})")
print("\nword-record array (wa+0x26 -> ptr):")
wp=rd32(WA+0x26)
print(f"  ptr={wp:06x}")
if BASE<=wp<BASE+len(data):
    print("  first 64 bytes:", rd(wp,64).hex())
print("\nphoneme buffer wa+0x962 first 96 bytes (as 4-byte words):")
pb=WA+0x962
print(" ", rd(pb,96).hex())
print("\nany nonzero in wa+0x962..wa+0x1962 (phoneme table)?")
seg=rd(WA+0x962,0x1000)
nz=sum(1 for b in seg if b); print(f"  {nz}/{len(seg)} nonzero bytes")
