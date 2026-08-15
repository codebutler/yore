#pragma once

#ifdef BOXEDWINE_YORE_DIAGNOSTICS

class KThread;

extern "C" void yore_profile_start();
extern "C" void yore_profile_stop();

U64 yoreProfileRunSliceStart();
void yoreProfileRunSliceEnd(U64 startUs, U64 guestUs, U64 drawUs);
void yoreProfileRecordThreadSlice(KThread* thread, U64 startUs, U64 durationUs);
void yoreProfileRecordXserverDraw(U64 startUs, U64 durationUs);
void yoreProfileRecordSyscall(KThread* thread, U32 number, U64 startUs, U64 durationUs,
    U32 result, U32 arg1, U32 arg2, U32 arg3, U32 arg4);

void yoreProfileWineClientRequest(KThread* thread, U64 requestChannel, U32 op, U32 requestDataSize);
void yoreProfileWineServerRead(KThread* thread, U64 requestChannel, U32 buffer, U32 count);
void yoreProfileWineServerReply(KThread* thread, U32 replyDataSize);
void yoreProfileWineClientReply(KThread* thread, U32 buffer, U32 count);

#endif
