import capstone,sys
BASE=0x10000
data=open('stub.bin','rb').read()
md=capstone.Cs(capstone.CS_ARCH_M68K, capstone.CS_MODE_M68K_040)
def show(addr,n,label):
    print(f"\n===== {label} @ {addr:06x} (fileoff {addr-BASE:#x}, filelen {len(data):#x}) =====")
    off=addr-BASE; c=0
    for insn in md.disasm(data[off:off+n*6], addr):
        print(f"  {insn.address:06x}: {insn.mnemonic:9} {insn.op_str}"); c+=1
        if c>=n: break
for spec in sys.argv[1:]:
    a,n=spec.split(':'); show(int(a,16),int(n),spec)
