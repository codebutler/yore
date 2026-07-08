BASE=0x10000
data=open('stub.bin','rb').read()
TB=0x100ea  # jump table base; target = 0x100e8 + signed16(word)
for sel in range(10):
    o=TB-BASE+sel*2
    w=int.from_bytes(data[o:o+2],'big')
    if w>=0x8000: w-=0x10000
    tgt=0x100e8+w
    print(f"  sel {sel}: word={w&0xffff:04x} -> handler 0x{tgt:06x}")
