/* MacinTalk 3 (68k Component) emulation harness — bring-up / trap logger.
 *
 * Loads the MacinTalk 3 synthesizer's component code resource (ttvi 10) into a
 * Musashi 68000, sets up a minimal Mac runtime (Memory Manager, Resource
 * Manager, Component Manager instance storage), and calls the component's
 * standard selectors (Open / Version / ...), logging every Toolbox/OS A-trap so
 * we can discover the exact runtime surface and the text->PCM seam.
 *
 * Trap mechanism: line-A (vector 10) -> TRAP_SENTINEL; an instruction hook
 * detects PC==TRAP_SENTINEL, reads the offending opcode off the stacked frame,
 * services the trap, advances the stacked PC past the A-word, and lets the RTE
 * at TRAP_SENTINEL resume the guest.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include "m68k.h"

typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32; typedef int32_t s32; typedef int16_t s16;

#define RAM_SIZE      0x01000000u   /* 16 MB */
#define CODE_BASE     0x00010000u
#define A5_BASE       0x00080000u
#define HEAP_BASE     0x00100000u
#define HEAP_END      0x00E00000u
#define USP_TOP       0x00EF0000u
#define SSP_TOP       0x00EFFF00u
#define PARAMS_BASE   0x00F00000u
#define TRAP_SENTINEL 0x00FF0000u
#define DONE_ADDR     0x00FF0010u
#define CRASH_ADDR    0x00FF0020u
#define INSTANCE      0x00ABCDE0u   /* fake ComponentInstance value */

static u8 RAM[RAM_SIZE];
static int g_finished = 0, g_crashed = 0;
static u32 g_heap = HEAP_BASE;
static long g_icount = 0;

/* ---- memory access ---- */
static inline u32 rd8 (u32 a){ return a<RAM_SIZE?RAM[a]:0; }
static inline u32 rd16(u32 a){ return (rd8(a)<<8)|rd8(a+1); }
static inline u32 rd32(u32 a){ return (rd16(a)<<16)|rd16(a+2); }
static u32 g_lastpc_x2=0; static int g_wOn=0;
static u32 g_watchA=0;
static void wlog2(u32 a,u32 v,int sz){ if(g_watchA && a>=g_watchA-1 && a<=g_watchA+3) printf("    {W%d @%06x=%x pc=%06x}\n",sz,a,v,g_lastpc_x2); }
static u32 g_seqStart=0,g_seqLast=0; static int g_seqLen=0,g_seqOn=0; static u32 g_seqBestStart=0; static int g_seqBest=0;
static inline void wr8 (u32 a,u32 v){ if(a<RAM_SIZE) RAM[a]=v&0xff;
    if(g_seqOn){ if(a==g_seqLast+1){ g_seqLen++; if(g_seqLen>g_seqBest){g_seqBest=g_seqLen;g_seqBestStart=g_seqStart;} }
                 else { g_seqStart=a; g_seqLen=1; } g_seqLast=a; }
    if(g_wOn && a>=0xeeffc8 && a<=0xeeffcf) printf("  [w8  @%06x=%02x i=%ld pc=%06x]\n",a,v&0xff,g_icount,g_lastpc_x2);
    wlog2(a,v,8); }
static inline void wr16(u32 a,u32 v){ wr8(a,v>>8); wr8(a+1,v); wlog2(a,v,16);
    if(g_wOn && a>=0xeeffc8 && a<=0xeeffce) printf("  [w16 @%06x=%04x i=%ld pc=%06x]\n",a,v&0xffff,g_icount,g_lastpc_x2); }
static inline void wr32(u32 a,u32 v){ wr16(a,v>>16); wr16(a+2,v); wlog2(a,v,32);
    if(g_wOn && a>=0xeeffc4 && a<=0xeeffcc) printf("  [w32 @%06x=%08x i=%ld pc=%06x]\n",a,v,g_icount,g_lastpc_x2); }

static u32 g_readW=0; static int g_readWn=0;   /* READW: log engine reads of an addr */
static void rlog(u32 a,int sz){ if(g_readW && a>=g_readW-3 && a<=g_readW+3 && g_readWn<60){
    g_readWn++; printf("  {R%d @%06x pc=%06x}\n",sz,a,g_lastpc_x2); } }
unsigned int m68k_read_memory_8 (unsigned int a){ rlog(a,8); return rd8(a); }
unsigned int m68k_read_memory_16(unsigned int a){ rlog(a,16); return rd16(a); }
unsigned int m68k_read_memory_32(unsigned int a){ rlog(a,32); return rd32(a); }
unsigned int m68k_read_disassembler_16(unsigned int a){ return rd16(a); }
unsigned int m68k_read_disassembler_32(unsigned int a){ return rd32(a); }
static u32 g_lastpc_x=0;
#define WATCH 0xeeffccu
static int g_watchOn=0;
static void watchlog(u32 a,u32 v,int sz){
    if(g_watchOn && a>=WATCH-2 && a<=WATCH+3)
        printf("  [WRITE%d @%06x = %0*x  pc=%06x]\n",sz,a,sz/4,v,g_lastpc_x);
}
void m68k_write_memory_8 (unsigned int a,unsigned int v){ watchlog(a,v,8); wr8(a,v); }
void m68k_write_memory_16(unsigned int a,unsigned int v){ watchlog(a,v,16); wr16(a,v); }
void m68k_write_memory_32(unsigned int a,unsigned int v){ watchlog(a,v,32); wr32(a,v); }

/* ---- bump allocator + handle table ---- */
static u32 bump(u32 size){ u32 p=(g_heap+3)&~3u; g_heap=p+((size+3)&~3u); if(g_heap>=HEAP_END){fprintf(stderr,"OUT OF HEAP\n");exit(2);} return p; }

#define MAX_H 1000000
static struct { u32 mp, data, size; } H[MAX_H];
static int nH=0;
static u32 new_handle(u32 size){
    u32 data=bump(size?size:1);
    u32 mp=bump(4); wr32(mp,data);
    H[nH].mp=mp; H[nH].data=data; H[nH].size=size; nH++;
    return mp;
}
static int find_h(u32 mp){ for(int i=0;i<nH;i++) if(H[i].mp==mp) return i; return -1; }

/* ---- resource table (MacinTalk 3's own fork) ---- */
#define MAX_R 64
static struct { char type[5]; s16 id; char file[128]; u32 handle; } R[MAX_R];
static int nR=0;
static void load_manifest(const char*path){
    FILE*f=fopen(path,"r"); if(!f){perror(path);exit(1);}
    char line[256];
    while(fgets(line,sizeof line,f)){
        char t[64],fn[128]; int id;
        if(sscanf(line,"%63[^\t]\t%d\t%127s",t,&id,fn)==3){
            strncpy(R[nR].type,t,4); R[nR].type[4]=0;
            R[nR].id=(s16)id; strncpy(R[nR].file,fn,127); R[nR].handle=0; nR++;
        }
    }
    fclose(f);
    printf("[manifest] %d resources\n",nR);
}
/* load resource bytes into a handle (cached) */
static u32 get_res_by_index(int idx){
    if(idx<0) return 0;
    if(R[idx].handle) return R[idx].handle;
    FILE*f=fopen(R[idx].file,"rb"); if(!f){printf("  !! missing %s\n",R[idx].file);return 0;}
    fseek(f,0,SEEK_END); long n=ftell(f); fseek(f,0,SEEK_SET);
    u32 h=new_handle((u32)n);
    u32 data=H[find_h(h)].data;
    for(long i=0;i<n;i++){ int c=fgetc(f); wr8(data+i,(u32)c); }
    fclose(f);
    R[idx].handle=h;
    return h;
}
static int find_res(const char*type,s16 id){
    for(int i=0;i<nR;i++) if(!strncmp(R[i].type,type,4)&&R[i].id==id) return i;
    return -1;
}
static int find_res_ind(const char*type,int oneBasedIndex){
    int k=0;
    for(int i=0;i<nR;i++) if(!strncmp(R[i].type,type,4)){ k++; if(k==oneBasedIndex) return i; }
    return -1;
}
static void typestr(u32 t,char*out){ out[0]=t>>24;out[1]=t>>16;out[2]=t>>8;out[3]=t;out[4]=0; }

/* ---- component instance storage + sound channel ---- */
static u32 g_storage = 0;
static u32 g_sndUserRoutine = 0, g_sndChan = 0;
static u32 g_lastpc = 0, g_crashfrom = 0;
static u32 g_tmTask[16], g_tmAddr[16]; static int g_nTM=0;
static u32 g_tmPrimed=0, g_tmCount=0;
static u32 g_lastCodePC=0, g_trapSitePC=0, g_watchAddr=0, g_workarea=0, g_voiceTtvd=0, g_voiceTtvw=0;
static unsigned long long g_micros=0; static unsigned long long g_microStep=10000;
static u32 g_dtAddr=0,g_dtParam=0; static int g_dtPending=0; static int g_synthRuns=0;
static int g_hitPhon=0,g_hitSeq=0,g_hitLoad=0,g_hitTok=0,g_hitFill=0,g_hitL2S=0;

/* ---- trap servicing ---- */
static u32 g_unhandled[64]; static int g_nu=0;
static void note_unhandled(u16 op){ for(int i=0;i<g_nu;i++) if(g_unhandled[i]==op) return; if(g_nu<64) g_unhandled[g_nu++]=op; }

/* user-stack helpers (Pascal/stack-based Toolbox traps) */
static u32 usp(void){ return m68k_get_reg(NULL,M68K_REG_USP); }
static void set_usp(u32 v){ m68k_set_reg(M68K_REG_USP,v); }

static long g_trapcount=0; static int g_curSel=-99;
/* ---- captured PCM ---- */
static u8 g_pcm[8*1024*1024]; static u32 g_pcmLen=0; static u32 g_pcmRate=22254; static u32 g_pcmBPS=1;
static u8 g_pendCmd[256][8]; static int g_nPend=0;   /* legacy LIFO (old pump) */
/* FIFO of queued SndDoCommand callBackCmds (faithful pump) */
static u8 g_fifo[1024][8]; static int g_fifoHead=0, g_fifoTail=0;
static int fifo_count(void){ return g_fifoTail-g_fifoHead; }
static void capture_sound_header(u32 hdr){
    u8 encode=rd8(hdr+20);
    u32 samplePtr=rd32(hdr);
    u32 frames, rate, bytesPerSample=1, src;
    if(encode==0xFF){ /* extended SoundHeader (extSH) */
        rate=rd32(hdr+8);
        frames=rd32(hdr+0x16);
        u16 sampleSize=rd16(hdr+0x30);
        bytesPerSample = sampleSize>8 ? 2 : 1;
        src = samplePtr? samplePtr : hdr+0x40;
    } else { /* standard */
        rate=rd32(hdr+8);
        frames=rd32(hdr+4);
        src = samplePtr? samplePtr : hdr+22;
    }
    if(rate) g_pcmRate = rate>>16;
    u32 nbytes = frames*bytesPerSample;
    printf("    [SoundHeader enc=%u frames=%u bps=%u rate=%u src=%06x] +%u bytes\n",
           encode,frames,bytesPerSample,g_pcmRate,src,nbytes);
    g_pcmBPS = bytesPerSample;
    for(u32 i=0;i<nbytes && g_pcmLen<sizeof(g_pcm);i++) g_pcm[g_pcmLen++]=rd8(src+i);
}
static void service_trap(u16 op){
    u32 base = op & 0xF9FF;     /* strip OS-trap flag bits 9,10 */
    g_trapcount++;
    if(0) printf("  [t%ld op=%04x @%06x]\n",g_trapcount,op,g_trapSitePC);
    switch(base){
    /* ---- Memory Manager (register-based) ---- */
    case 0xA122: { /* NewHandle (clear if bit9) */
        u32 sz=m68k_get_reg(NULL,M68K_REG_D0);
        u32 h=new_handle(sz);
        if(op&0x0200){ u32 d=H[find_h(h)].data; for(u32 i=0;i<sz;i++) wr8(d+i,0); }
        m68k_set_reg(M68K_REG_A0,h); m68k_set_reg(M68K_REG_D0,0);
        printf("  NewHandle(%u) -> h=%06x\n",sz,h); break; }
    case 0xA11E: { /* NewPtr (clear if bit9) */
        u32 sz=m68k_get_reg(NULL,M68K_REG_D0);
        u32 p=bump(sz?sz:1);
        if(op&0x0200) for(u32 i=0;i<sz;i++) wr8(p+i,0);
        m68k_set_reg(M68K_REG_A0,p); m68k_set_reg(M68K_REG_D0,0);
        if(sz==24700) g_workarea=p;
        printf("  NewPtr(%u) -> p=%06x\n",sz,p); break; }
    case 0xA023: printf("  DisposeHandle(%06x)\n",m68k_get_reg(NULL,M68K_REG_A0)); m68k_set_reg(M68K_REG_D0,0); break;
    case 0xA01F: printf("  DisposePtr(%06x)\n",m68k_get_reg(NULL,M68K_REG_A0)); m68k_set_reg(M68K_REG_D0,0); break;
    case 0xA029: m68k_set_reg(M68K_REG_D0,0); break; /* HLock */
    case 0xA02A: m68k_set_reg(M68K_REG_D0,0); break; /* HUnlock */
    case 0xA049: case 0xA04A: m68k_set_reg(M68K_REG_D0,0); break; /* HPurge/HNoPurge */
    case 0xA069: m68k_set_reg(M68K_REG_D0,0); break; /* HGetState -> state byte 0 */
    case 0xA06A: m68k_set_reg(M68K_REG_D0,0); break; /* HSetState */
    case 0xA024: { /* SetHandleSize */
        u32 h=m68k_get_reg(NULL,M68K_REG_A0), sz=m68k_get_reg(NULL,M68K_REG_D0); int i=find_h(h);
        if(i>=0){ u32 nd=bump(sz); u32 od=H[i].data,os=H[i].size; for(u32 k=0;k<(sz<os?sz:os);k++) wr8(nd+k,rd8(od+k)); H[i].data=nd; H[i].size=sz; wr32(h,nd);}
        m68k_set_reg(M68K_REG_D0,0); printf("  SetHandleSize(%06x,%u)\n",h,sz); break; }
    case 0xA025: { /* GetHandleSize */
        u32 h=m68k_get_reg(NULL,M68K_REG_A0); int i=find_h(h);
        { u32 sz2=i>=0?H[i].size:0; m68k_set_reg(M68K_REG_D0,sz2); printf("  GetHandleSize(%06x)->%u\n",h,sz2); } break; }
    case 0xA128: { /* RecoverHandle: A0=ptr -> A0=handle */
        u32 p=m68k_get_reg(NULL,M68K_REG_A0); u32 h=0; for(int i=0;i<nH;i++) if(H[i].data==p){h=H[i].mp;break;}
        m68k_set_reg(M68K_REG_A0,h); break; }
    case 0xA02E: { /* BlockMove: A0=src A1=dst D0=count */
        u32 s=m68k_get_reg(NULL,M68K_REG_A0),d=m68k_get_reg(NULL,M68K_REG_A1),n=m68k_get_reg(NULL,M68K_REG_D0);
        for(u32 i=0;i<n;i++) wr8(d+i,rd8(s+i)); m68k_set_reg(M68K_REG_D0,0); break; }
    case 0xA040: m68k_set_reg(M68K_REG_D0,0); break; /* ReserveMem */
    case 0xA11D: m68k_set_reg(M68K_REG_D0,HEAP_END-g_heap); break; /* MaxMem-ish */
    case 0xA162: m68k_set_reg(M68K_REG_D0,HEAP_END-g_heap); break; /* PurgeSpace */

    /* ---- Resource Manager (stack-based, Pascal): theType,theID -> Handle ---- */
    case 0xA9A0: case 0xA99C: case 0xA81F: case 0xA80E: {
        u32 sp=usp(); s16 id=(s16)rd16(sp); u32 type=rd32(sp+2);
        char ts[5]; typestr(type,ts);
        u32 h;
        if(!strncmp(ts,"ttvd",4) && g_voiceTtvd){ h=g_voiceTtvd; }   /* serve loaded voice */
        else if(!strncmp(ts,"ttvw",4) && g_voiceTtvw){ h=g_voiceTtvw; } /* voice wavetable */
        else { int idx=find_res(ts,id); if(idx<0) idx=find_res_ind(ts,id); h=get_res_by_index(idx); }
        wr32(sp+6,h); set_usp(sp+6);
        printf("  Get1Resource(%04x)('%s',%d) -> h=%06x\n",op,ts,id,h); break; }
    case 0xA9A3: { /* ReleaseResource(theHandle) - pop 4 */
        u32 sp=usp(); set_usp(sp+4); break; }
    case 0xA992: { /* DetachResource(theHandle) - pop 4 */
        u32 sp=usp(); set_usp(sp+4); break; }
    case 0xA99A: { /* CloseResFile(refNum) - pop 2 */
        u32 sp=usp(); set_usp(sp+2); break; }
    case 0xA998: { /* UseResFile(refNum) - pop 2 */
        u32 sp=usp(); set_usp(sp+2); break; }
    case 0xA81A: { /* HOpenResFile(vRefNum,dirID,name,perm):Integer -> fake refNum 2 */
        u32 sp=usp(); wr16(sp+12,2); set_usp(sp+12);
        printf("  HOpenResFile -> refNum 2\n"); break; }
    case 0xA9AF: m68k_set_reg(M68K_REG_D0,0); break; /* ResError -> noErr (reg D0) */
    case 0xA994: m68k_set_reg(M68K_REG_A0,2); break; /* CurResFile */

    /* ---- Component Manager dispatch (selector in D0) ---- */
    case 0xA82A: {
        s16 sel=(s16)m68k_get_reg(NULL,M68K_REG_D0); u32 sp=usp();
        switch(sel){
        case 16: /* GetComponentInstanceStorage(self):Handle  [self,result] */
            wr32(sp+4,g_storage); set_usp(sp+4);
            printf("  GetComponentInstanceStorage -> %06x\n",g_storage); break;
        case 17: /* SetComponentInstanceStorage(self, storage)  [storage,self] */
            g_storage=rd32(sp); set_usp(sp+8);
            printf("  SetComponentInstanceStorage(storage=%06x)\n",g_storage); break;
        case 14: /* [self] -> long */ wr32(sp+4,0); set_usp(sp+4); break;
        case 21: /* [self] -> word */ wr16(sp+4,0); set_usp(sp+4); break;
        case 24: /* [word] -> word */ wr16(sp+2,0); set_usp(sp+2); break;
        case 13: /* [long,long] -> void */ set_usp(sp+8); break;
        default: printf("  _ComponentDispatch sel=%d (UNMODELED) @site=%06x\n",sel,g_trapSitePC); break;
        }
        m68k_set_reg(M68K_REG_D0,0); break; }

    /* ---- Gestalt (register: D0=selector in, A0=response out, D0=err) ---- */
    case 0xA1AD: {
        u32 sel=m68k_get_reg(NULL,M68K_REG_D0); char ts[5]; typestr(sel,ts);
        u32 resp=0;
        if(sel==0x70726f63) resp=5;       /* 'proc' -> gestalt68040 (engine needs >=68030) */
        else if(sel==0x66707520) resp=0;  /* 'fpu ' -> none */
        m68k_set_reg(M68K_REG_A0,resp); m68k_set_reg(M68K_REG_D0,0);
        printf("  Gestalt('%s') -> %u\n",ts,resp); break; }

    /* ---- Sound Manager (stack-based) — the PCM seam ---- */
    case 0xA807: { /* SndNewChannel(VAR chan, synth, init, userRoutine):OSErr [result word at top after 14 arg bytes] */
        u32 sp=usp();
        u32 userRoutine=rd32(sp);        /* last pushed */
        u32 initL=rd32(sp+4);
        u16 synth=rd16(sp+8);
        u32 chanVar=rd32(sp+10);         /* &chan (pea) */
        u32 chan=new_handle(0x100); chan=H[find_h(chan)].data; /* a SndChannel block */
        wr32(chanVar,chan);
        g_sndUserRoutine=userRoutine; g_sndChan=chan;
        wr16(sp+14,0); set_usp(sp+14);   /* OSErr=noErr */
        printf("  SndNewChannel(synth=%d, init=%08x, userRoutine=%06x) -> chan=%06x\n",synth,initL,userRoutine,chan);
        break; }
    case 0xA801: { /* SndDisposeChannel(chan, quietNow):OSErr [chan(4),quiet(2)] */
        u32 sp=usp(); wr16(sp+6,0); set_usp(sp+6); printf("  SndDisposeChannel\n"); break; }
    case 0xA804: { /* SndDoImmediate(chan, cmd*):OSErr  stack:[cmdPtr][chan][result] */
        u32 sp=usp(); u32 cmdPtr=rd32(sp);
        u16 cmd=rd16(cmdPtr); u16 p1=rd16(cmdPtr+2); u32 p2=rd32(cmdPtr+4);
        printf("  SndDoImmediate cmd=%u p1=%u p2=%08x %s [sel %d]\n",cmd,p1,p2,cmd==81?"(bufferCmd!)":"",g_curSel);
        if(cmd==81 && p2) capture_sound_header(p2);   /* bufferCmd -> PCM */
        wr16(sp+8,0); set_usp(sp+8); break; }
    case 0xA803: { /* SndDoCommand(chan, cmd*, noWait):OSErr  stack:[noWait][cmdPtr][chan][result] */
        u32 sp=usp(); u32 cmdPtr=rd32(sp+2);
        u16 cmd=rd16(cmdPtr); u16 p1=rd16(cmdPtr+2); u32 p2=rd32(cmdPtr+4);
        printf("  SndDoCommand cmd=%u p1=%u p2=%08x %s [sel %d]\n",cmd,p1,p2,cmd==81?"(bufferCmd!)":cmd==13?"(callBackCmd)":"",g_curSel);
        if(cmd==81 && p2) capture_sound_header(p2);
        if(cmd==13 && g_nPend<255){ /* callBackCmd: snapshot the 8-byte SndCommand for later replay */
            for(int k=0;k<8;k++) g_pendCmd[g_nPend][k]=rd8(cmdPtr+k);
            g_nPend++; }
        if(cmd==13 && g_fifoTail<1024){ /* faithful pump FIFO (in-order) */
            for(int k=0;k<8;k++) g_fifo[g_fifoTail][k]=rd8(cmdPtr+k);
            g_fifoTail++; }
        wr16(sp+10,0); set_usp(sp+10); break; }
    case 0xA800: { /* SoundDispatch(selector in D0). Voice-file resolve = 0x0614000c */
        u32 d0=m68k_get_reg(NULL,M68K_REG_D0);
        if(d0==0x0614000c){ /* stack: [&spec][type'fref'][arg2][resultWord] */
            u32 sp=usp(); u32 spec=rd32(sp);
            wr16(spec,0); wr32(spec+2,0); wr8(spec+6,0);  /* dummy FSSpec: vRef0,dir0,name"" */
            wr16(sp+12,0); set_usp(sp+12);                 /* OSErr=noErr */
            printf("  SoundDispatch(voice-resolve) -> noErr, dummy FSSpec\n");
        } else { printf("  SoundDispatch (D0=%08x) stub\n",d0); m68k_set_reg(M68K_REG_D0,0); }
        break; }

    /* ---- Time Manager (register: A0 = &TMTask; tmAddr at A0+6) ---- */
    case 0xA058: case 0xA458: { /* InsTime / InsXTime */
        u32 t=m68k_get_reg(NULL,M68K_REG_A0);
        if(g_nTM<16){ g_tmTask[g_nTM]=t; g_tmAddr[g_nTM]=rd32(t+6); g_nTM++; }
        m68k_set_reg(M68K_REG_D0,0); break; }
    case 0xA059: m68k_set_reg(M68K_REG_D0,0); break; /* RmvTime */
    case 0xA05A: { /* PrimeTime: A0=&TMTask, D0=count */
        u32 t=m68k_get_reg(NULL,M68K_REG_A0), cnt=m68k_get_reg(NULL,M68K_REG_D0);
        g_tmPrimed=t; g_tmCount=cnt; m68k_set_reg(M68K_REG_D0,0);
        printf("  *** PrimeTime(task=%06x count=%d) during selector %d ***\n",t,(s32)cnt,g_curSel); break; }

    /* ---- SysEnvirons (register: A0=&SysEnvRec, D0=versionReq in / err out) ---- */
    case 0xA090: { u32 rec=m68k_get_reg(NULL,M68K_REG_A0);
        wr16(rec+0,2);        /* environsVersion */
        wr16(rec+2,0);        /* machineType (unknown ok) */
        wr16(rec+4,0x0710);   /* systemVersion = 7.1 */
        wr16(rec+6,5);        /* processor = cpu68040 */
        wr8 (rec+8,0);        /* hasFPU */
        wr8 (rec+9,1);        /* hasColorQD */
        wr16(rec+10,5);       /* keyBoardType */
        wr16(rec+12,0);       /* atDrvrVersNum */
        wr16(rec+14,0);       /* sysVRefNum — last field; SysEnvRec is 16 bytes (0..15) */
        m68k_set_reg(M68K_REG_D0,0); printf("  SysEnvirons -> sysVer=0x710 proc=68040\n"); break; }
    case 0xA082: { /* _DTInstall(dtTaskPtr in A0): DeferredTask{qLink,qType,dtFlags,dtAddr@+8,dtParam@+0xc} */
        u32 rec=m68k_get_reg(NULL,M68K_REG_A0);
        g_dtAddr=rd32(rec+8); g_dtParam=rd32(rec+0xc); g_dtPending=1;
        m68k_set_reg(M68K_REG_D0,0); break; }
    case 0xA193: { /* Microseconds -> returns A0=hi32, D0=lo32 of an advancing us counter */
        g_micros += g_microStep;
        m68k_set_reg(M68K_REG_A0,(u32)(g_micros>>32));
        m68k_set_reg(M68K_REG_D0,(u32)(g_micros&0xffffffffULL)); break; }
    case 0xA146: case 0xA346: case 0xA746: m68k_set_reg(M68K_REG_A0,0x00100); break; /* Get*TrapAddress */
    case 0xABFF: case 0xA9FF: printf("  [Debugger/DebugStr]\n"); break;
    case 0xA9C8: break; /* SysBeep */

    default:
        note_unhandled(op);
        printf("  !! UNHANDLED trap %04x (base %04x) — returning noErr\n",op,base);
        m68k_set_reg(M68K_REG_D0,0);
        break;
    }
}

/* ---- instruction hook: trap dispatch + completion/crash detection ---- */
static int g_trace = 0;
void instr_hook(unsigned int pc){
    g_icount++;
    if(pc==TRAP_SENTINEL){
        u32 sp=m68k_get_reg(NULL,M68K_REG_SP);      /* supervisor A7 */
        static int dbg=0;
        if(dbg<3){ printf("  [TRAP@sentinel] sp=%06x isp=%06x usp=%06x | sr=%04x pc=%06x op@pc=%04x op@pc-2=%04x\n",
            sp, m68k_get_reg(NULL,M68K_REG_ISP), m68k_get_reg(NULL,M68K_REG_USP),
            rd16(sp), rd32(sp+2), rd16(rd32(sp+2)), rd16(rd32(sp+2)-2)); dbg++; }
        u32 stackedPC=rd32(sp+2);                    /* frame: SR(2),PC(4) */
        u16 op=rd16(stackedPC);
        g_trapSitePC=stackedPC;
        wr32(sp+2, stackedPC+2);                      /* resume past the A-word */
        service_trap(op);
        return;
    }
    if(pc==0x107bc0) g_synthRuns++;
    if(pc==0x10d7e2) g_hitPhon++;      /* get-next-phoneme (letter-to-sound consumer) */
    if(pc==0x10e022) g_hitSeq++;       /* per-frame sequencer */
    if(pc==0x10a928) g_hitLoad++;      /* LoadNextFrame */
    if(pc==0x10258e) g_hitTok++;       /* get-words (tokenizer) */
    if(pc==0x100d7a) g_hitFill++;      /* fill word record from text */
    if(pc==0x102760) g_hitL2S++;       /* letter-to-sound (vtable+0xd8) */
    if(pc==0x10ed14 && getenv("PITCHLOG")){ /* pitch->period lookup: log inputs */
        static int n=0; if(n++<40){
            u32 wa=g_workarea;
            printf("  [pitch] wa=%06x $5bca=%d $5bcc=%d ($5b8c=%d a1=%06x)\n",
                   wa,(s16)rd16(wa+0x5bca),(s16)rd16(wa+0x5bcc),(s16)rd16(wa+0x5b8c),
                   m68k_get_reg(NULL,M68K_REG_A1)); } }
    if(pc==0x112cc||pc==0x1130c){      /* ttvi-by-id loaders: log requested id */
        u32 sp=m68k_get_reg(NULL,M68K_REG_SP);
        printf("  [ttvi-loader %06x] id=%d (args: +4=%08x +8=%08x)\n",pc,(s16)rd16(sp+8+2),rd32(sp+4),rd32(sp+8));
    }
    if(pc==DONE_ADDR){ g_finished=1; m68k_end_timeslice(); return; }
    if(pc==CRASH_ADDR){ g_crashed=1; g_crashfrom=g_lastpc; m68k_end_timeslice(); return; }
    /* catch the instruction that first sets A6 to a garbage value */
    { static u32 prevA6=0; static int done=0; u32 a6=m68k_get_reg(NULL,M68K_REG_A6);
      if(!done && a6!=prevA6 && a6!=0 && (a6<0x100000||a6>0xEF0000)
         && (prevA6==0||(prevA6>=0x100000&&prevA6<=0xEF0000))){ done=1;
        printf("  [A6 SET BAD a6=%08x (was %08x) by instr @%06x i=%ld]\n",a6,prevA6,g_lastpc,g_icount);
        u32 a=g_lastpc-0x10; char buf[160];
        for(int i=0;i<10;i++){ int k=m68k_disassemble(buf,a,M68K_CPU_TYPE_68040);
          printf("    %06x: %s%s\n",a,buf,a==g_lastpc?"  <==":""); a+=k; } }
      prevA6=a6; }
    /* catch the transition into bad/low memory: the instruction that jumps there */
    if(pc<0x1000 && g_lastpc>=CODE_BASE && g_lastpc<HEAP_END){
        static int n=0; if(n++<3){
          printf("  [DERAIL -> pc=%06x from %06x i=%ld] disasm at source:\n",pc,g_lastpc,g_icount);
          u32 a=g_lastpc-0x18; char buf[160];
          for(int i=0;i<14;i++){ int k=m68k_disassemble(buf,a,M68K_CPU_TYPE_68040);
            printf("    %06x: %s%s\n",a,buf,a==g_lastpc?"  <== last good":""); a+=k; } }
    }
    g_lastpc=pc; g_lastpc_x=pc; g_lastpc_x2=pc;
    if(pc>=CODE_BASE && pc<HEAP_END) g_lastCodePC=pc;
    /* At each unlk-style epilogue, check whether the saved-a6 about to be popped
     * is garbage; the first such frame base is the corrupted address. */
    { static int done=0;
      if(!done){ u32 ir=rd16(pc);
        if(ir==0x4E5E){ /* unlk a6 */
          u32 fb=m68k_get_reg(NULL,M68K_REG_A6); u32 sa=rd32(fb);
          if(sa!=0 && (sa<0x100000 || sa>0xEF0000)){ done=1; g_watchAddr=fb;
            printf("  [CORRUPT FRAME] unlk@%06x frameBase=%06x savedA6=%08x i=%ld -> watch %06x\n",
                   pc,fb,sa,g_icount,fb); } } } }
    if(g_trace){
        char buf[160]; m68k_disassemble(buf,pc,M68K_CPU_TYPE_68040);
        printf("T %06x %s\n",pc,buf);
    }
}

/* ---- set up and call a component selector ---- */
static u32 push32(u32 sp,u32 v){ sp-=4; wr32(sp,v); return sp; }
static u32 push16(u32 sp,u32 v){ sp-=2; wr16(sp,v); return sp; }

static s32 call_component(u32 entry, s16 what, u32*params, int nparams, u32 storage){
    /* Build ComponentParameters at PARAMS_BASE: flags(1),paramSize(1),what(2),params[] */
    wr8(PARAMS_BASE,0);
    wr8(PARAMS_BASE+1,(u8)(nparams*4));
    wr16(PARAMS_BASE+2,(u16)what);
    for(int i=0;i<nparams;i++) wr32(PARAMS_BASE+4+i*4, params[i]);

    u32 sp=USP_TOP;
    sp=push32(sp,PARAMS_BASE);   /* arg2: ComponentParameters* -> [a6+12] */
    sp=push32(sp,storage);       /* arg1: storage/self        -> [a6+8]  */
    sp=push32(sp,DONE_ADDR);     /* return address */
    m68k_set_reg(M68K_REG_SR,0x0000); /* ensure user mode */
    m68k_set_reg(M68K_REG_ISP,SSP_TOP);/* supervisor stack for exception frames */
    set_usp(sp);
    m68k_set_reg(M68K_REG_SP,sp);     /* user mode A7 = USP */
    m68k_set_reg(M68K_REG_PC,entry);
    m68k_set_reg(M68K_REG_D0,0);

    g_curSel=what;
    g_finished=g_crashed=0; g_icount=0;
    for(int guard=0; guard<20000 && !g_finished && !g_crashed; guard++)
        m68k_execute(100000);
    s32 result=(s32)m68k_get_reg(NULL,M68K_REG_D0);
    printf("[call what=%d] finished=%d crashed=%d insns=%ld result=%d (0x%x) crashfrom=%06x lastCodePC=%06x\n",what,g_finished,g_crashed,g_icount,result,(u32)result,g_crashfrom,g_lastCodePC);
    return result;
}

/* call a Pascal proc with one pointer arg on the stack (e.g. the sound callback) */
static u32 g_cbScratch = 0;
static void call_pascal1(u32 addr, u32 arg){
    if(!addr) return;
    u32 sp=USP_TOP-0x6000;
    /* userRoutine reads $8(a6) as the SndCommand ptr; push chan($c) then cmd($8) */
    sp-=4; wr32(sp,g_sndChan);    /* $c(a6): chan */
    sp-=4; wr32(sp,arg);          /* $8(a6): cmd ptr */
    sp-=4; wr32(sp,DONE_ADDR);    /* return */
    m68k_set_reg(M68K_REG_SR,0x0000);
    m68k_set_reg(M68K_REG_ISP,SSP_TOP);
    m68k_set_reg(M68K_REG_USP,sp);
    m68k_set_reg(M68K_REG_SP,sp);
    m68k_set_reg(M68K_REG_A1,arg);
    m68k_set_reg(M68K_REG_PC,addr);
    g_finished=g_crashed=0;
    for(int g=0;g<6000 && !g_finished && !g_crashed;g++) m68k_execute(50000);
}
/* call a C-style proc with one pointer arg at 8(a6) (link a6 frame): push arg, return */
static void call_func1(u32 addr, u32 arg){
    if(!addr) return;
    u32 sp=USP_TOP-0x5000;
    sp-=4; wr32(sp,arg);          /* 8(a6) after link: arg0 */
    sp-=4; wr32(sp,DONE_ADDR);    /* 4(a6): return */
    m68k_set_reg(M68K_REG_SR,0x0000);
    m68k_set_reg(M68K_REG_ISP,SSP_TOP);
    m68k_set_reg(M68K_REG_USP,sp);
    m68k_set_reg(M68K_REG_SP,sp);
    m68k_set_reg(M68K_REG_PC,addr);
    g_finished=g_crashed=0;
    for(int g=0;g<8000 && !g_finished && !g_crashed;g++) m68k_execute(50000);
}
/* run a bare 68k subroutine (e.g. a Time Manager task or sound callback) */
static void call_sub(u32 addr, u32 a0, u32 a1){
    if(!addr) return;
    u32 sp=USP_TOP-0x4000;
    sp-=4; wr32(sp,DONE_ADDR);
    m68k_set_reg(M68K_REG_SR,0x0000);
    m68k_set_reg(M68K_REG_ISP,SSP_TOP);
    m68k_set_reg(M68K_REG_USP,sp);
    m68k_set_reg(M68K_REG_SP,sp);
    m68k_set_reg(M68K_REG_A0,a0);
    m68k_set_reg(M68K_REG_A1,a1);
    m68k_set_reg(M68K_REG_PC,addr);
    g_finished=g_crashed=0;
    for(int g=0; g<4000 && !g_finished && !g_crashed; g++) m68k_execute(50000);
}
static void write_wav(const char*path){
    u32 n=g_pcmLen; FILE*f=fopen(path,"wb"); if(!f){perror(path);return;}
    u32 byteRate=g_pcmRate, dataLen=n;
    u32 riff=36+dataLen;
    fwrite("RIFF",1,4,f); fwrite(&riff,4,1,f); fwrite("WAVE",1,4,f);
    fwrite("fmt ",1,4,f); u32 sixteen=16; fwrite(&sixteen,4,1,f);
    u16 pcm=1,ch=1,bits=8; u32 sr=g_pcmRate; u16 ba=1;
    fwrite(&pcm,2,1,f); fwrite(&ch,2,1,f); fwrite(&sr,4,1,f);
    fwrite(&byteRate,4,1,f); fwrite(&ba,2,1,f); fwrite(&bits,2,1,f);
    fwrite("data",1,4,f); fwrite(&dataLen,4,1,f);
    fwrite(g_pcm,1,n,f); fclose(f);
    printf("[wav] wrote %s: %u samples @ %u Hz, 8-bit mono\n",path,n,g_pcmRate);
}

/* ================= public speak API (native + wasm) =================
 * The productized seam Butler's wasm build exports:
 *   mt_boot()                      -> 0 ok. Init 68k memory/CPU, load the engine
 *                                    (res/manifest_mt3.txt + ttvi 10 code), run
 *                                    the component's Version + Open.
 *   mt_use_voice(ttvd, ttvw|NULL)  -> 0 ok. Load a voice ttvd (+ optional ttvw
 *                                    wavetable for effect voices), run UseVoice.
 *   mt_speak(text)                 -> PCM byte count (>0) or -err. SpeakBuffer +
 *                                    the faithful pump (callBackCmd FIFO ->
 *                                    userRoutine; deferred task cb2) to done.
 *   mt_pcm()/mt_pcm_len()/mt_rate(): the rendered 8-bit mono PCM buffer.
 * Files are read with fopen — under emscripten, JS seeds MEMFS first.
 */
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define MT_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define MT_EXPORT
#endif

static u32 api_chan=0;

static void mt_cpu_init(void){
    memset(RAM,0,RAM_SIZE);
    wr32(0x00, SSP_TOP);
    wr32(0x04, CODE_BASE);
    for(int v=2; v<256; v++) wr32(v*4, CRASH_ADDR);
    wr32(10*4, TRAP_SENTINEL);
    wr16(TRAP_SENTINEL, 0x4E73);
    wr16(DONE_ADDR, 0x4E71);
    wr16(CRASH_ADDR,0x4E71);
}

MT_EXPORT int mt_boot(void){
    mt_cpu_init();
    load_manifest("res/manifest_mt3.txt");
    int ci=find_res("ttvi",10);
    if(ci<0){ printf("[api] engine code (ttvi 10) missing\n"); return -1; }
    FILE*f=fopen(R[ci].file,"rb"); if(!f){ perror(R[ci].file); return -1; }
    fseek(f,0,SEEK_END); long clen=ftell(f); fseek(f,0,SEEK_SET);
    for(long i=0;i<clen;i++) wr8(CODE_BASE+i,(u32)fgetc(f)); fclose(f);
    m68k_init();
    m68k_set_cpu_type(M68K_CPU_TYPE_68040);
    m68k_set_instr_hook_callback(instr_hook);
    m68k_pulse_reset();
    m68k_set_reg(M68K_REG_ISP,SSP_TOP);
    m68k_set_reg(M68K_REG_SR,0x0000);
    m68k_set_reg(M68K_REG_USP,USP_TOP);
    m68k_set_reg(M68K_REG_A5,A5_BASE);
    g_storage=0;
    call_component(CODE_BASE, -4, NULL, 0, INSTANCE);           /* Version */
    if(g_crashed) return -2;
    u32 p[1]={INSTANCE};
    call_component(CODE_BASE, -1, p, 1, INSTANCE);              /* Open */
    if(g_crashed) return -3;
    api_chan=0;
    for(u32 X=HEAP_BASE; X<g_heap-0xb4; X+=2)
        if(rd32(X+0xac)==g_workarea && rd32(X)==0x12345678){ api_chan=X; break; }
    if(!api_chan){ printf("[api] channel not found after Open\n"); return -4; }
    printf("[api] boot ok: channel=%06x workarea=%06x\n",api_chan,g_workarea);
    return 0;
}

static u32 mt_load_file_handle(const char*path){
    FILE*f=fopen(path,"rb"); if(!f) return 0;
    fseek(f,0,SEEK_END); long n=ftell(f); fseek(f,0,SEEK_SET);
    u32 h=new_handle((u32)n); u32 d=H[find_h(h)].data;
    for(long i=0;i<n;i++) wr8(d+i,(u32)fgetc(f));
    fclose(f); return h;
}

MT_EXPORT int mt_use_voice(const char*ttvd_path, const char*ttvw_path){
    if(!api_chan) return -1;
    g_voiceTtvd=mt_load_file_handle(ttvd_path);
    if(!g_voiceTtvd){ printf("[api] ttvd %s missing\n",ttvd_path); return -2; }
    g_voiceTtvw = (ttvw_path && *ttvw_path) ? mt_load_file_handle(ttvw_path) : 0;
    u32 vspec=bump(64);
    u32 sv[4]={0,vspec,0,0};
    s32 r=call_component(CODE_BASE, 8, sv, 4, api_chan);        /* UseVoice */
    if(g_crashed) return -3;
    if((s16)r!=0){ printf("[api] UseVoice err %d\n",(s16)r); return -4; }
    printf("[api] voice ok: %s%s%s\n",ttvd_path,ttvw_path?" + ":"",ttvw_path?ttvw_path:"");
    return 0;
}

MT_EXPORT int mt_speak(const char*txt){
    if(!api_chan) return -1;
    u32 wa=rd32(api_chan+0xac);
    u32 n=(u32)strlen(txt);
    if(!n) return 0;
    /* per-utterance reset of harness-side capture/queues */
    g_pcmLen=0; g_fifoHead=g_fifoTail=0; g_nPend=0; g_dtPending=0;
    u32 tp=bump(n+2);
    for(u32 i=0;i<n;i++) wr8(tp+i,(u8)txt[i]); wr8(tp+n,0);
    /* SpeakBuffer (sel 1): flags=2 kNoSpeechInterrupt */
    u32 sb[4]={2, n, tp, 0};
    call_component(CODE_BASE, 1, sb, 4, api_chan);
    if(g_crashed) return -2;
    /* faithful pump: pop callBackCmd FIFO -> userRoutine; fire deferred task */
    u32 cbUser=rd32(api_chan+0x74);
    u32 cbScratch=PARAMS_BASE+0x200;
    int round=0, maxr=200000;
    while(round<maxr && !g_crashed){
        if(g_dtPending){ u32 dta=g_dtAddr,dtp=g_dtParam; g_dtPending=0; call_sub(dta,dtp,dtp); }
        else if(fifo_count()>0){
            for(int k=0;k<8;k++) wr8(cbScratch+k,g_fifo[g_fifoHead][k]);
            g_fifoHead++;
            call_pascal1(cbUser,cbScratch);
        } else break;
        round++;
    }
    (void)wa;
    if(g_crashed) return -3;
    printf("[api] speak ok: %u bytes (%d pump rounds)\n",g_pcmLen,round);
    return (int)g_pcmLen;
}

MT_EXPORT unsigned char* mt_pcm(void){ return g_pcm; }
MT_EXPORT unsigned int mt_pcm_len(void){ return g_pcmLen; }
MT_EXPORT unsigned int mt_rate(void){ return g_pcmRate?g_pcmRate:22254; }

#ifdef MT_NO_MAIN
/* wasm build: no CLI main; the exports above are the whole surface. */
#else
int main(int argc,char**argv){
    if(argc>1 && !strcmp(argv[1],"api")){ /* native test of the public API */
        if(mt_boot()) return 1;
        if(mt_use_voice("res/zarvox_ttvd_8.bin",NULL)) return 1;
        if(mt_speak("Hello from the A P I.")<=0) return 1;
        g_pcmBPS=1; write_wav("api_test1.wav");
        if(mt_use_voice("res/cellos_ttvd_35.bin","res/cellos_ttvw_9.bin")) return 1;
        if(mt_speak("Doo da doo da dum.")<=0) return 1;
        g_pcmBPS=1; write_wav("api_test2.wav");
        printf("[api] test done: api_test1.wav (zarvox) + api_test2.wav (cellos)\n");
        return 0;
    }
    /* low memory + vectors */
    memset(RAM,0,RAM_SIZE);
    wr32(0x00, SSP_TOP);          /* initial SSP */
    wr32(0x04, CODE_BASE);        /* initial PC (unused; we set manually) */
    for(int v=2; v<256; v++) wr32(v*4, CRASH_ADDR);   /* default: crash sentinel */
    wr32(10*4, TRAP_SENTINEL);    /* line-A emulator */
    wr16(TRAP_SENTINEL, 0x4E73);  /* RTE */
    wr16(DONE_ADDR, 0x4E71);      /* NOP (detected by hook) */
    wr16(CRASH_ADDR,0x4E71);

    load_manifest("res/manifest_mt3.txt");

    /* load component code (ttvi 10) at CODE_BASE */
    int ci=find_res("ttvi",10);
    FILE*f=fopen(R[ci].file,"rb"); if(!f){perror("code");return 1;}
    fseek(f,0,SEEK_END); long clen=ftell(f); fseek(f,0,SEEK_SET);
    for(long i=0;i<clen;i++) wr8(CODE_BASE+i,(u32)fgetc(f)); fclose(f);
    printf("[code] ttvi 10 loaded at %06x (%ld bytes)\n",CODE_BASE,clen);

    m68k_init();
    m68k_set_cpu_type(M68K_CPU_TYPE_68040);
    m68k_set_instr_hook_callback(instr_hook);
    m68k_pulse_reset();
    /* user mode, our stacks */
    m68k_set_reg(M68K_REG_ISP,SSP_TOP);
    m68k_set_reg(M68K_REG_SR,0x0000);   /* user mode, ints enabled */
    m68k_set_reg(M68K_REG_USP,USP_TOP);
    m68k_set_reg(M68K_REG_A5,A5_BASE);

    /* Allocate component globals storage up front and register it, so calls
     * after open can GetComponentInstanceStorage. */
    g_storage = 0;  /* component sets it during Open */

    printf("\n=== CALL: Version (what=-4) ===\n");
    call_component(CODE_BASE, -4, NULL, 0, INSTANCE);

    printf("\n=== CALL: Open (what=-1) ===\n");
    u32 p[1]={INSTANCE};
    call_component(CODE_BASE, -1, p, 1, INSTANCE);

    if(argc>1 && !strcmp(argv[1],"dump")){
        printf("\n=== finding channel: workarea=%06x ===\n",g_workarea);
        u32 ch=0;
        for(u32 X=HEAP_BASE; X<g_heap-0xb4; X+=2) if(rd32(X+0xac)==g_workarea){
            u32 Y=rd32(X+0xb0);
            printf("  candidate channel@%06x  +0xac=%06x +0xb0(vtable)=%06x\n",X,g_workarea,Y);
            if(!ch) ch=X;
        }
        if(!ch){ printf("  channel not found\n"); ch=INSTANCE; }
        printf("\n=== channel(INSTANCE)=%06x first 0xC0 bytes ===\n",ch);
        for(u32 o=0;o<0xc0;o+=16){
            printf("  +%02x:",o);
            for(int k=0;k<16;k+=4) printf(" %08x",rd32(ch+o+k));
            printf("\n");
        }
        u32 vt=rd32(ch+0xb0);
        printf("  channel+0xac(workarea)=%06x  channel+0xb0(vtable)=%06x\n",rd32(ch+0xac),vt);
        printf("  vtable+0x44=%06x +0x6c=%06x +0xac=%06x\n",rd32(vt+0x44),rd32(vt+0x6c),rd32(vt+0xac));
    } else if(argc>1 && !strcmp(argv[1],"scan")){
        /* ttvi code ranges (loaded resources) */
        u32 lo[32],hi[32]; int nr=0;
        for(int i=0;i<nR;i++) if(!strncmp(R[i].type,"ttvi",4) && R[i].handle){
            int hi_=find_h(R[i].handle); lo[nr]=H[hi_].data; hi[nr]=H[hi_].data+H[hi_].size; nr++; }
        #define INCODE(x) ({ u32 _x=(x); int _ok=0; for(int _i=0;_i<nr;_i++) if(_x>=lo[_i]&&_x<hi[_i]){_ok=1;break;} _ok; })
        printf("\n=== scan: %d ttvi code ranges; searching heap for synth vtable ===\n",nr);
        int found=0;
        for(u32 v=HEAP_BASE; v<g_heap-0x100 && found<10; v+=2){
            u32 m44=rd32(v+0x44), m6c=rd32(v+0x6c), mac=rd32(v+0xac);
            if(INCODE(m44)&&INCODE(m6c)&&INCODE(mac)){
                printf("  vtable@%06x: +44=%06x +6c=%06x +ac=%06x\n",v,m44,m6c,mac);
                /* who points here (channel+0xb0 == v)? */
                for(u32 c=HEAP_BASE;c<g_heap-0xb4;c+=2) if(rd32(c+0xb0)==v){
                    printf("    -> channel@%06x (channel+0xb0 = vtable)\n",c); }
                found++;
            }
        }
        if(!found) printf("  (no vtable found — Open did not create a channel/backend)\n");
    } else if(argc>1 && !strcmp(argv[1],"say")){
        /* load a voice ttvd into a handle for the Resource Manager to serve.
         * VOICE env = path to a ttvd bin (default Zarvox). */
        const char*vpath=getenv("VOICE")?getenv("VOICE"):"res/zarvox_ttvd_8.bin";
        FILE*vf=fopen(vpath,"rb");
        if(vf){ fseek(vf,0,SEEK_END); long vn=ftell(vf); fseek(vf,0,SEEK_SET);
            g_voiceTtvd=new_handle((u32)vn); u32 vd=H[find_h(g_voiceTtvd)].data;
            for(long i=0;i<vn;i++) wr8(vd+i,(u32)fgetc(vf)); fclose(vf);
            printf("\n[voice] ttvd %s loaded -> handle %06x (%ld bytes)\n",vpath,g_voiceTtvd,vn);
        } else printf("\n[voice] %s MISSING\n",vpath);
        /* effect voices ($5c=1/2) also need their ttvw wavetable: TTVW env */
        if(getenv("TTVW")){ FILE*wf=fopen(getenv("TTVW"),"rb");
            if(wf){ fseek(wf,0,SEEK_END); long wn=ftell(wf); fseek(wf,0,SEEK_SET);
                g_voiceTtvw=new_handle((u32)wn); u32 wd=H[find_h(g_voiceTtvw)].data;
                for(long i=0;i<wn;i++) wr8(wd+i,(u32)fgetc(wf)); fclose(wf);
                printf("[voice] ttvw %s loaded -> handle %06x (%ld bytes)\n",getenv("TTVW"),g_voiceTtvw,wn);
            } else printf("[voice] ttvw %s MISSING\n",getenv("TTVW")); }
        /* find channel */
        u32 chan=0;
        for(u32 X=HEAP_BASE; X<g_heap-0xb4; X+=2) if(rd32(X+0xac)==g_workarea && rd32(X)==0x12345678){ chan=X; break; }
        /* Set-Voice (sel 8): params[1]=voice spec (dummy non-null) */
        u32 vspec=bump(64);
        printf("\n=== CALL: Set-Voice(sel 8) channel=%06x ===\n",chan);
        u32 sv[4]={0,vspec,0,0};
        call_component(CODE_BASE, 8, sv, 4, chan);
        /* Speak (sel 7). IMPORTANT: the handle param is a SEPARATE scratch buffer
         * the engine preprocesses the text INTO (worker 0x111da passes *handle as
         * $5df8); passing the text's own buffer makes the engine overwrite the
         * text while reading it. */
        const char*txt = argc>2 ? argv[2] : "Hello.";
        u32 n=(u32)strlen(txt);
        u32 tp=bump(n+2);                          /* raw text (plain ptr) */
        for(u32 i=0;i<n;i++) wr8(tp+i,(u8)txt[i]); wr8(tp+n,0);
        u32 th=new_handle(n*4+256);                /* scratch handle (preprocess dest) */
        u32 td=tp;                                 /* params[3] = text data ptr */
        u32 sizeVar=bump(4);
        printf("\n=== CALL: Speak(sel 7) text=\"%s\" ===\n",txt);
        u32 vt=rd32(chan+0xb0), speakM=rd32(vt+0xac);
        printf("  VTABLE methods: +0x40=%06x +0x44=%06x +0x6c=%06x +0x70=%06x +0xac=%06x\n",
               rd32(vt+0x40),rd32(vt+0x44),rd32(vt+0x6c),rd32(vt+0x70),rd32(vt+0xac));
        printf("  channel=%06x vtable=%06x speakMethod=%06x — disasm:\n",chan,vt,speakM);
        { u32 a=speakM; char buf[160];
          for(int i=0;i<24;i++){ int k=m68k_disassemble(buf,a,M68K_CPU_TYPE_68040); printf("    %06x: %s\n",a,buf); a+=k; } }
        if(getenv("DIS2")){ u32 a=strtoul(getenv("DIS2"),0,16); char buf[160];
          printf("  --- disasm @%06x ---\n",a);
          for(int i=0;i<44;i++){ int k=m68k_disassemble(buf,a,M68K_CPU_TYPE_68040); printf("    %06x: %s\n",a,buf); a+=k; } }
        /* sel7 worker: params[1]=text Handle, params[2]=length, params[3]=text data ptr
         * ($1026a0 uses params[3] as text start, params[2] as length). */
        if(getenv("READW")) g_readW=rd32(chan+0xac)+(u32)strtoul(getenv("READW"),0,16);
        g_watchA=rd32(chan+0xac)+(getenv("WATCH")?strtoul(getenv("WATCH"),0,16):0x5746);
        printf("  watching wa+$%x @%06x\n",getenv("WATCH")?(u32)strtoul(getenv("WATCH"),0,16):0x5746,g_watchA);
        u32 sp4[4]={sizeVar, th, n, td};
        if(getenv("TRACE")) g_trace=1;
        g_seqOn=1; g_seqBest=0; g_seqLen=0;        /* find the largest buffer Speak writes (phoneme stream) */
        call_component(CODE_BASE, 7, sp4, 4, chan);
        g_seqOn=0;
        printf("  [Speak's largest write run: %d bytes @ %06x]\n",g_seqBest,g_seqBestStart);
        g_trace=0;
        if(getenv("DUMPRAM")){ /* dump heap region for offline capstone disasm */
            const char*dp=getenv("DUMPRAM"); FILE*df=fopen(dp,"wb");
            if(df){ fwrite(RAM+HEAP_BASE,1,g_heap-HEAP_BASE,df); fclose(df);
                printf("  [DUMPRAM] wrote %u bytes of heap (base=%06x) to %s\n",g_heap-HEAP_BASE,HEAP_BASE,dp); }
        }
        if(getenv("SEQTEST")){
            u32 wa=rd32(chan+0xac);
            u32 INITPH=0x10e0f8, GENERATE=0x10ece2; /* 0x10e0f8 sets phase $5c36=1; 0x10ece2 = vtable+0x70 generate */
            #define BANK(b) rd32(wa+(b))
            printf("\n=== SEQTEST v2: init phase ($5c36=1) then drive generate (vtable+0x70) ===\n");
            printf("  pre-init: phase$5c36=%u frameIdx$56b6=%u target$5746=%08x amp$5752=%04x\n",
                   rd16(wa+0x5c36),rd16(wa+0x56b6),BANK(0x5746),rd16(wa+0x5752));
            printf("  pre-init flags: $569a=%u $56a2(framesPerSeg)=%u $56bc(subfPerFrame)=%u $5df4(textCursor)=%06x $5de8(textStart)=%06x $5dec(len)=%u\n",
                   rd16(wa+0x569a),rd16(wa+0x56a2),rd16(wa+0x56bc),rd32(wa+0x5df4),rd32(wa+0x5de8),rd32(wa+0x5dec));
            if(getenv("RESETCUR")){ /* faithful utterance-reset: cursor->start, clear read state */
                wr32(wa+0x5df4, rd32(wa+0x5de8));  /* text cursor = text start */
                wr8(wa+0x5dfc,0);                  /* char accumulator = 0 */
                wr16(wa+0x569a,0);                 /* not-done */
                wr16(wa+0x569e,0);                 /* phoneme index = 0 */
                wr16(wa+0x5e48,1); wr16(wa+0x5e4a,0); /* word idx=1, count=0 (force re-tokenize) */
                printf("  [RESETCUR] cursor->start=%06x, $569a=0, wordIdx=1/0\n", rd32(wa+0x5df4));
            }
            g_hitPhon=g_hitSeq=g_hitLoad=0;
            call_func1(INITPH,wa);
            printf("  after 0x10e0f8: phase$5c36=%u seq=%d load=%d phon=%d tok=%d fill=%d l2s=%d | $569a=%u $56a2=%u $56bc=%u\n",
                   rd16(wa+0x5c36),g_hitSeq,g_hitLoad,g_hitPhon,g_hitTok,g_hitFill,g_hitL2S,
                   rd16(wa+0x569a),rd16(wa+0x56a2),rd16(wa+0x56bc));
            { /* dump word records 0..3 after the init drive */
              u32 arr=rd32(wa+0x26);
              for(int wi=0;wi<4;wi++){ u32 rec=arr+wi*0xe8;
                printf("  wordRec[%d]@%06x: type$28=%04x text=\"",wi,rec,rd16(rec+0x28));
                for(int k=0;k<12;k++){ u8 c=rd8(rec+0x2d+k); if(c>=32&&c<127) putchar(c); else break; }
                printf("\" len$2c=%u dict$b4=%04x phonLen$69=%u phon=\"",rd8(rec+0x2c),rd16(rec+0xb4),rd8(rec+0x69));
                for(int k=0;k<16;k++){ u8 c=rd8(rec+0x6a+k); if(c>=32&&c<127) putchar(c); else break; }
                printf("\"\n"); } }
            for(int t=0;t<24;t++){
                u32 pcm0=g_pcmLen; int ph0=g_hitPhon,sq0=g_hitSeq,ld0=g_hitLoad;
                call_func1(GENERATE,wa);
                printf("  t%02d: phase$5c36=%u frameIdx$56b6=%u | seq+=%d load+=%d phon+=%d | target$5746=%08x amp$5752=%04x active$575a=%08x | pcm+=%u crashed=%d\n",
                       t,rd16(wa+0x5c36),rd16(wa+0x56b6),g_hitSeq-sq0,g_hitLoad-ld0,g_hitPhon-ph0,
                       BANK(0x5746),rd16(wa+0x5752),BANK(0x575a),g_pcmLen-pcm0,g_crashed);
                if(g_crashed){ printf("  (crashed, stop)\n"); break; }
            }
            if(g_pcmLen>0){ g_pcmBPS=1; write_wav("zarvox_seq.wav"); printf("  -> wrote zarvox_seq.wav (%u bytes)\n",g_pcmLen); }
        }
        printf("  sizeVar now = %u\n", rd32(sizeVar));
        printf("  textHandle=%06x  channel+0xf0=%04x\n",th,rd16(chan+0xf0));
        { u32 wa=rd32(chan+0xac);
          u32 frArr=rd32(wa+0x26); u32 frCount=rd16(wa+0x5e4a);
          printf("  [frames] array=%06x count=%u\n",frArr,frCount);
          for(u32 fi=0; fi<frCount && fi<4; fi++){ u32 fr=frArr+fi*0xe8;
            int nz=0; for(int k=0;k<0xe8;k++) if(rd8(fr+k))nz++;
            printf("    frame[%u]@%06x: %d/%d nonzero bytes; first 32: ",fi,fr,nz,0xe8);
            for(int k=0;k<32;k++) printf("%02x",rd8(fr+k)); printf("\n"); }
          printf("  [after speak] workarea=%06x  textStart($5de8)=%06x len($5dec)=%u end($5df0)=%06x\n",
                 wa,rd32(wa+0x5de8),rd32(wa+0x5dec),rd32(wa+0x5df0));
          printf("  phon/frame counters: $5e48=%u $5e4a=%u $5dfc=%u  text@start=%c%c%c\n",
                 rd16(wa+0x5e48),rd16(wa+0x5e4a),rd16(wa+0x5dfc),
                 rd8(rd32(wa+0x5de8)),rd8(rd32(wa+0x5de8)+1),rd8(rd32(wa+0x5de8)+2)); }
        /* ---- drive synthesis. argv[3]: probe a single selector once; else pump. ---- */
        if(argc>3){
            int ps=atoi(argv[3]);
            printf("\n=== probe selector %d after Speak ===\n",ps);
            u32 z[4]={0,0,0,0};
            call_component(CODE_BASE, (s16)ps, z, 4, chan);
            printf("  -> pcm=%u crashed=%d\n",g_pcmLen,g_crashed);
        } else if(getenv("PUMP2")){
            /* ===== FAITHFUL PUMP (per driver spec, UPDATE 4) =====
             * Speak queued the text. Start: $f0=1 (start-request) + sel 4 ONCE.
             * Then only: pop callBackCmd FIFO in order -> userRoutine (0x11a5e:
             * $f2--, set $6e, emit, _DTInstall cb2) -> fire deferred task (cb2
             * 0x119ec -> generate). Never call sel 4 again; never force flags. */
            u32 wa=rd32(chan+0xac);
            u32 cbUser=rd32(chan+0x74);
            u32 cbScratch=PARAMS_BASE+0x200;
            printf("\n=== PUMP2: faithful async driver ===\n");
            printf("  pre: $f0=%u $f2=%d $6e=%u $78=%u $8e=%u $90=%u $a2=%u | phase$5c36=%u gate=%u/%u\n",
                   rd16(chan+0xf0),(s16)rd16(chan+0xf2),rd16(chan+0x6e),rd16(chan+0x78),
                   rd16(chan+0x8e),rd16(chan+0x90),rd16(chan+0xa2),
                   rd16(wa+0x5c36),rd16(wa+0x5c3c),rd16(wa+0x5e4e));
            /* SpeakBuffer (sel 1, worker 0x1085e): the REAL speak-start.
             * (chan, textPtr, len, controlFlags). flags=2 (kNoSpeechInterrupt)
             * skips the stop-current path. Resets flags, clears TM tasks, calls
             * vtable+0x34 (engine utterance-start: queue text + start machine),
             * then emits the first buffer. sel 7 was TextToPhonemes all along. */
            g_hitSeq=g_hitLoad=g_hitPhon=g_hitTok=g_hitFill=g_hitL2S=0;
            { u32 sb[4]={2 /*flags*/, n /*len*/, tp /*textPtr*/, 0};
              /* worker args from ComponentParameters: $c=textPtr $10=len $14=flags
               * — mapping: params[2]=textPtr(low arg), params[1]=len, params[0]=flags */
              printf("  calling SpeakBuffer(sel 1, text=%06x len=%u flags=2)  [$5b8c=%d $5ba6=%d $5714=%04x]\n",
                     tp,n,(s16)rd16(wa+0x5b8c),(s16)rd16(wa+0x5ba6+2),rd16(wa+0x5714));
              call_component(CODE_BASE,1,sb,4,chan);
              printf("  after SpeakBuffer worker: [$5b8c=%d $5ba6=%d $5714=%04x]\n",
                     (s16)rd16(wa+0x5b8c),(s16)rd16(wa+0x5ba6+2),rd16(wa+0x5714)); }
            printf("  after SpeakBuffer: pcm=%u fifo=%d dtPend=%d crashed=%d | seq=%d load=%d phon=%d tok=%d fill=%d l2s=%d | $f2=%d $6e=%u phase=%u gate=%u/%u $569a=%u $56a2=%u\n",
                   g_pcmLen,fifo_count(),g_dtPending,g_crashed,
                   g_hitSeq,g_hitLoad,g_hitPhon,g_hitTok,g_hitFill,g_hitL2S,
                   (s16)rd16(chan+0xf2),rd16(chan+0x6e),rd16(wa+0x5c36),rd16(wa+0x5c3c),rd16(wa+0x5e4e),
                   rd16(wa+0x569a),rd16(wa+0x56a2));
            { /* word records after sel 4 */
              u32 arr=rd32(wa+0x26);
              for(int wi=0;wi<4;wi++){ u32 rec=arr+wi*0xe8;
                printf("  wordRec[%d]: type$28=%04x text=\"",wi,rd16(rec+0x28));
                for(int k=0;k<12;k++){ u8 c=rd8(rec+0x2d+k); if(c>=32&&c<127) putchar(c); else break; }
                printf("\" phon$69=%u \"",rd8(rec+0x69));
                for(int k=0;k<16;k++){ u8 c=rd8(rec+0x6a+k); if(c>=32&&c<127) putchar(c); else break; }
                printf("\"\n"); } }
            int maxr=getenv("ROUNDS")?atoi(getenv("ROUNDS")):200;
            int round=0;
            while(round<maxr && !g_crashed){
                int did=0;
                /* 1. fire pending deferred task (the generate) */
                if(g_dtPending){ u32 dta=g_dtAddr,dtp=g_dtParam; g_dtPending=0;
                    g_hitSeq=g_hitLoad=g_hitPhon=g_hitTok=g_hitFill=g_hitL2S=0;
                    call_sub(dta,dtp,dtp); did=1;
                    if(round<20||g_hitPhon) printf("  r%03d DT: seq=%d load=%d phon=%d tok=%d fill=%d l2s=%d | phase=%u gate=%u/%u tgt=%08x amp=%04x | $78=%u $8e=%u $90=%u\n",
                        round,g_hitSeq,g_hitLoad,g_hitPhon,g_hitTok,g_hitFill,g_hitL2S,
                        rd16(wa+0x5c36),rd16(wa+0x5c3c),rd16(wa+0x5e4e),rd32(wa+0x5746),rd16(wa+0x5752),
                        rd16(chan+0x78),rd16(chan+0x8e),rd16(chan+0x90));
                }
                /* 2. complete one buffer: pop FIFO head callBackCmd -> userRoutine */
                else if(fifo_count()>0){
                    for(int k=0;k<8;k++) wr8(cbScratch+k,g_fifo[g_fifoHead][k]);
                    g_fifoHead++;
                    u32 p0=g_pcmLen;
                    call_pascal1(cbUser,cbScratch); did=1;
                    if(round<20||g_pcmLen>p0) printf("  r%03d CB: pcm=%u(+%u) fifo=%d dtPend=%d | $f2=%d $6e=%u $78=%u\n",
                        round,g_pcmLen,g_pcmLen-p0,fifo_count(),g_dtPending,
                        (s16)rd16(chan+0xf2),rd16(chan+0x6e),rd16(chan+0x78));
                }
                if(!did){ printf("  r%03d idle: fifo empty, no DT -> engine done or stalled\n",round); break; }
                round++;
            }
            printf("  PUMP2 done: rounds=%d pcm=%u crashed=%d | phase=%u $569a=%u $56a2=%u wordIdx=%u/%u\n",
                   round,g_pcmLen,g_crashed,rd16(wa+0x5c36),rd16(wa+0x569a),rd16(wa+0x56a2),
                   rd16(wa+0x5e48),rd16(wa+0x5e4a));
            if(g_pcmLen>0){ g_pcmBPS=1;
                const char*wp=getenv("WAV")?getenv("WAV"):"zarvox_pump2.wav";
                write_wav(wp); printf("  -> %s\n",wp); }
        } else {
            printf("\n=== task records (chan+0x102 array) after Speak ===\n");
            for(int i=0;i<8;i++){ u32 tr=chan+0x102+i*0x24; printf("  task[%d]@%06x: qType=%04x tmAddr=%06x tmCount=%d\n",
                i,tr,rd16(tr+4),rd32(tr+6),(s32)rd32(tr+10)); }
            /* fire the live task callbacks (interrupt sim) */
            printf("--- fire live task callbacks ---\n");
            for(int i=0;i<8;i++){ u32 tr=chan+0x102+i*0x24; u32 ta=rd32(tr+6);
                if(ta){ u32 p0=g_pcmLen; call_sub(ta,tr,tr); printf("  task[%d] tmAddr=%06x ran %ld insns crashed=%d pcm=%u\n",i,ta,g_icount,g_crashed,g_pcmLen); (void)p0; } }
            g_seqOn=1;
            printf("\n=== pump: kickoff (force f0 + sel 4) then drain sound callbacks ===\n");
            u32 cbScratch=PARAMS_BASE+0x200;
            u32 before=g_pcmLen;
            u32 wa=rd32(chan+0xac);
            if(getenv("GATE")){ /* force the formant-synth gate ($5c3c!=0, $5e4e==1) */
                for(int t=0;t<12;t++){
                    g_seqBest=0; g_seqLen=0;
                    /* simulate "buffers drained": clear buffers-in-flight so word-proc sets the gate */
                    wr16(chan+0xf2,0); wr16(wa+0xf2,0);
                    wr16(chan+0xf0,1);
                    if(getenv("RESETIDX")) wr16(wa+0x5e48, t);   /* point word index at a word */
                    { u32 zz[4]={0,0,0,0}; call_component(CODE_BASE,4,zz,4,chan); }
                    printf("    [t%d sel4: gate=%u/%u | F=%08x %08x %08x amp=%04x %04x %04x %04x | wordIdx $5e48=%u/%u\n",
                           t,rd16(wa+0x5c3c),rd16(wa+0x5e4e),
                           rd32(wa+0x5746),rd32(wa+0x574a),rd32(wa+0x574e),
                           rd16(wa+0x5752),rd16(wa+0x5754),rd16(wa+0x5756),rd16(wa+0x5758),
                           rd16(wa+0x5e48),rd16(wa+0x5e4a));
                    /* drain a callback to free a buffer */
                    if(g_nPend>0){ g_nPend--; for(int k=0;k<8;k++) wr8(cbScratch+k,g_pendCmd[g_nPend][k]); call_pascal1(rd32(chan+0x74),cbScratch); }
                    if(!getenv("NOFORCE")){ wr16(wa+0x5c3c,1); wr16(wa+0x5e4e,1); }
                    u32 z[4]={0,0,0,0};
                    /* call formant method vtable+0x40 directly with a4=workarea */
                    u32 vt=rd32(chan+0xb0), genM=rd32(vt+0x40);
                    u32 sp=USP_TOP-0x8000; sp-=4; wr32(sp,wa); sp-=4; wr32(sp,DONE_ADDR);
                    m68k_set_reg(M68K_REG_SR,0); m68k_set_reg(M68K_REG_ISP,SSP_TOP);
                    m68k_set_reg(M68K_REG_USP,sp); m68k_set_reg(M68K_REG_SP,sp);
                    m68k_set_reg(M68K_REG_A4,wa); m68k_set_reg(M68K_REG_PC,genM);
                    g_finished=g_crashed=0;
                    for(int g=0;g<4000&&!g_finished&&!g_crashed;g++) m68k_execute(50000);
                    /* capture the freshly-written sample buffer */
                    u32 nb = g_seqBest>0 ? (u32)g_seqBest : 0;
                    for(u32 i=0;i<nb && g_pcmLen<sizeof(g_pcm);i++) g_pcm[g_pcmLen++]=rd8(g_seqBestStart+i);
                    printf("  GATE t%d: formant ran insns=%ld crashed=%d wrote=%dB@%06x pcm=%u\n",
                           t,g_icount,g_crashed,g_seqBest,g_seqBestStart,g_pcmLen);
                    (void)z;
                }
                if(g_pcmLen>before){ g_pcmBPS=1; write_wav("zarvox_formant.wav"); }
            }
            wr16(chan+0xf0,1);
            { u32 z[4]={0,0,0,0}; call_component(CODE_BASE,4,z,4,chan); }
            printf("  after kickoff: pcm=%u pending=%d crashed=%d\n",g_pcmLen,g_nPend,g_crashed);
            u32 cb2=rd32(chan+0x70), cbUser=rd32(chan+0x74);
            printf("  channel callbacks: +0x70=%06x (->vtable+0x70 synth?)  +0x74=%06x (emit)\n",cb2,cbUser);
            (void)cb2;
            int steps=0, quiet=0, dts=0;
            int maxr=getenv("ROUNDS")?atoi(getenv("ROUNDS")):40; for(int round=0; round<maxr && quiet<60 && !g_crashed; round++){
                u32 p0=g_pcmLen;
                /* drain callBackCmds: userRoutine runs (emits + _DTInstall's the synth) */
                while(g_nPend>0 && !g_crashed){
                    g_nPend--; int idx=g_nPend;
                    for(int k=0;k<8;k++) wr8(cbScratch+k, g_pendCmd[idx][k]);
                    call_pascal1(cbUser, cbScratch); steps++;
                }
                /* fire the deferred task (the real synthesis): cb2 with A1=dtParam */
                if(g_dtPending){ u32 dta=g_dtAddr,dtp=g_dtParam; g_dtPending=0; g_synthRuns=0;
                    if(round<6) printf("    [before cb2: $8e=%u $90=%u $6e=%u $78=%u]\n",
                        rd16(dtp+0x8e),rd16(dtp+0x90),rd16(dtp+0x6e),rd16(dtp+0x78));
                    if(getenv("CLR8E")){ wr16(dtp+0x8e,0); wr16(dtp+0x90,0); }
                    call_sub(dta, dtp, dtp); dts++;
                    if(round<6) printf("    [dt fire cb2=%06x: synthRuns=%d gate=%u/%u F=%08x amp=%04x dtPendAfter=%d]\n",
                        dta,g_synthRuns,rd16(wa+0x5c3c),rd16(wa+0x5e4e),rd32(wa+0x5746),rd16(wa+0x5752),g_dtPending);
                }
                else { /* nothing scheduled: nudge with a sel-4 to keep it going */
                    wr16(chan+0xf0,1); u32 z[4]={0,0,0,0}; call_component(CODE_BASE,4,z,4,chan); }
                if(g_pcmLen==p0) quiet++; else quiet=0;
                if(round<8 || round%500==0) printf("  round %d: pcm=%u cbsteps=%d dtfires=%d crashed=%d\n",round,g_pcmLen,steps,dts,g_crashed);
            }
            printf("  deferred-task fires: %d\n",dts);
            printf("  done: pcm=%u callbacks=%d\n",g_pcmLen,steps);
            printf("  [longest sequential byte-write run: %d bytes @ %06x]\n",g_seqBest,g_seqBestStart);
            printf("  pumped: captured %u PCM bytes (bps=%u rate=%u)\n",g_pcmLen,g_pcmBPS,g_pcmRate);
            if(g_pcmLen>before) write_wav("zarvox_hello.wav");
        }
    } else if(argc>1 && !strcmp(argv[1],"speak")){
        const char*txt = argc>2 ? argv[2] : "Hello.";
        u32 n=(u32)strlen(txt);
        u32 th=new_handle(n+1);                 /* text Handle */
        u32 td=H[find_h(th)].data;
        for(u32 i=0;i<n;i++) wr8(td+i,(u8)txt[i]); wr8(td+n,0);
        u32 sizeVar=bump(4);                     /* param0: VAR for size out */
        printf("\n=== CALL: Speak(sel 7) text=\"%s\" handle=%06x len=%u ===\n",txt,th,n);
        /* params: [0]=&sizeVar, [1]=textHandle, [2]=len(nonzero), [3]=1(nonzero) */
        u32 sp4[4]={sizeVar, th, n, 1};
        u32 chan=0;
        for(u32 X=HEAP_BASE; X<g_heap-0xb4; X+=2) if(rd32(X+0xac)==g_workarea && rd32(X)==0x12345678){ chan=X; break; }
        printf("  channel=%06x (vtable=%06x)\n", chan, rd32(chan+0xb0));
        call_component(CODE_BASE, 7, sp4, 4, chan);
        printf("  sizeVar now = %u\n", rd32(sizeVar));
    } else if(argc>1){
        int sel=atoi(argv[1]);
        printf("\n=== CALL: synth selector %d (4 zero args), storage=%06x ===\n",sel,g_storage);
        u32 z[4]={0,0,0,0};
        call_component(CODE_BASE, (s16)sel, z, 4, g_storage);
    }

    printf("\nUnhandled traps seen: ");
    for(int i=0;i<g_nu;i++) printf("%04x ",g_unhandled[i]);
    printf("\n");
    return 0;
}
#endif /* MT_NO_MAIN */
