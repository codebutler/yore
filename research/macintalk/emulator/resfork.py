"""Minimal classic-Mac resource-fork reader for AppleDouble (._*) / .rsrc files."""
import struct
def read_rfork(path):
    d=open(path,'rb').read()
    if d[:4]==b'\x00\x05\x16\x07':            # AppleDouble wrapper
        n=struct.unpack('>H',d[0x18:0x1a])[0]; o=0x1a
        for _ in range(n):
            eid,off,ln=struct.unpack('>III',d[o:o+12]);o+=12
            if eid==2: return d[off:off+ln]
        raise ValueError("no resource fork entry")
    return d                                   # already a bare resource fork
def parse(path):
    """Return {type: {id: (name, bytes)}}"""
    rf=read_rfork(path)
    dataOff,mapOff,dataLen,mapLen=struct.unpack('>IIII',rf[:16])
    m=rf[mapOff:mapOff+mapLen]
    tlRel=struct.unpack('>H',m[24:26])[0]; nameRel=struct.unpack('>H',m[26:28])[0]
    nt=struct.unpack('>h',m[tlRel:tlRel+2])[0]+1; o=tlRel+2; out={}
    for _ in range(nt):
        t=m[o:o+4].decode('latin1'); cnt=struct.unpack('>h',m[o+4:o+6])[0]+1
        refOff=struct.unpack('>H',m[o+6:o+8])[0]; o+=8
        ro=tlRel+refOff; items={}
        for _ in range(cnt):
            rid=struct.unpack('>h',m[ro:ro+2])[0]; nm=struct.unpack('>h',m[ro+2:ro+4])[0]
            doff=struct.unpack('>I',m[ro+4:ro+8])[0]&0xFFFFFF; ro+=12
            absd=dataOff+doff; ln=struct.unpack('>I',rf[absd:absd+4])[0]
            body=rf[absd+4:absd+4+ln]
            name=None
            if nm!=-1:
                np=mapOff+nameRel+nm; L=rf[np]; name=rf[np+1:np+1+L].decode('latin1')
            items[rid]=(name,body)
        out[t]=items
    return out
def res(path,typ,rid):
    return parse(path)[typ][rid][1]
if __name__=='__main__':
    import sys
    for t,items in parse(sys.argv[1]).items():
        print(t, {i:(n,len(b)) for i,(n,b) in items.items()})
