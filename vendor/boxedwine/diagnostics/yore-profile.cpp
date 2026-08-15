/*
 * Buffered guest CPU and Wine server-protocol profiling for Yore diagnostics.
 * All events remain in WASM memory during the measured interval. Stopping the
 * profiler writes a folded CPU profile, a Chrome/Perfetto trace, and an opcode
 * latency summary to /d_drive for one-shot retrieval by the host.
 */

#include "boxedwine.h"
#include "yore-profile.h"

#ifdef BOXEDWINE_YORE_DIAGNOSTICS

#include <stdio.h>

static const U32 YORE_PROFILE_STACK_DEPTH = 12;

struct YoreProfileStack {
    U32 pid;
    U32 depth;
    U32 eips[YORE_PROFILE_STACK_DEPTH];
    U64 elapsedUs;
};

struct YoreWineRequestTrace {
    U32 id;
    U32 pid;
    U32 tid;
    U32 serverPid;
    U32 serverTid;
    U32 op;
    U32 requestDataSize;
    U32 replyDataSize;
    U32 serverRequestBytes;
    U32 clientReplyBytes;
    U32 replyHeaderBytes;
    U8 replyHeader[8];
    U32 clientDepth;
    U32 clientEips[YORE_PROFILE_STACK_DEPTH];
    U64 requestChannel;
    U64 clientSentUs;
    U64 serverFirstReadUs;
    U64 serverReadyUs;
    U64 serverReplyUs;
    U64 clientDoneUs;
};

enum YoreTimelineKind : U32 {
    YORE_TIMELINE_GUEST_CPU,
    YORE_TIMELINE_CALLBACK_GAP,
    YORE_TIMELINE_XSERVER_DRAW,
};

struct YoreTimelineEvent {
    U64 startUs;
    U64 durationUs;
    U32 pid;
    U32 tid;
    U32 eip;
    U32 kind;
};

struct YoreSyscallTrace {
    U64 startUs;
    U64 durationUs;
    U32 pid;
    U32 tid;
    U32 number;
    U32 result;
    U32 args[4];
    BString fdPath;
};

struct YoreWineOpSummary {
    U32 count;
    U32 complete;
    U64 queueUs;
    U64 handlerUs;
    U64 replyUs;
    U64 totalUs;
    U64 maxUs;
};

static YoreProfileStack yoreProfileStacks[8192];
static std::vector<YoreWineRequestTrace> yoreWineRequests;
static std::vector<YoreTimelineEvent> yoreTimeline;
static std::vector<YoreSyscallTrace> yoreSyscalls;
static bool yoreProfileActive;
static U32 yoreProfileStartedMs;
static U32 yoreWineNextRequestId;
static U32 yoreWineServerActiveIndex;
static U64 yoreProfileStartedUs;
static U64 yoreProfileLastSliceEndUs;
static U64 yoreProfileGapUs;
static U64 yoreProfileXServerUs;
static U64 yoreProfileRunSliceOtherUs;

static void yoreWriteJsonString(FILE* file, const char* value) {
    fputc('"', file);
    for (const unsigned char* p = (const unsigned char*)value; p && *p; ++p) {
        switch (*p) {
        case '"': fputs("\\\"", file); break;
        case '\\': fputs("\\\\", file); break;
        case '\b': fputs("\\b", file); break;
        case '\f': fputs("\\f", file); break;
        case '\n': fputs("\\n", file); break;
        case '\r': fputs("\\r", file); break;
        case '\t': fputs("\\t", file); break;
        default:
            if (*p < 0x20) fprintf(file, "\\u%04x", *p);
            else fputc(*p, file);
        }
    }
    fputc('"', file);
}

static void yoreRecordTimeline(U32 kind, U64 startUs, U64 durationUs, KThread* thread = nullptr) {
    if (!yoreProfileActive || !durationUs) return;
    YoreTimelineEvent event = {};
    event.kind = kind;
    event.startUs = startUs;
    event.durationUs = durationUs;
    if (thread && thread->process && thread->cpu) {
        event.pid = thread->process->id;
        event.tid = thread->id;
        event.eip = thread->cpu->seg[CS].address + thread->cpu->eip.u32;
    }
    yoreTimeline.push_back(event);
}

static U32 yoreCaptureStack(KThread* thread, U32 eips[YORE_PROFILE_STACK_DEPTH]) {
    if (!thread || !thread->cpu || !thread->memory) return 0;
    U32 depth = 0;
    eips[depth++] = thread->cpu->seg[CS].address + thread->cpu->eip.u32;

    U32 ebp = thread->cpu->reg[5].u32;
    while (depth < YORE_PROFILE_STACK_DEPTH && ebp && thread->memory->canRead(ebp, 8)) {
        U32 nextEbp = thread->memory->readd(ebp);
        U32 returnEip = thread->memory->readd(ebp + 4);
        if (!returnEip) break;
        eips[depth++] = returnEip;
        if (!nextEbp || nextEbp <= ebp || nextEbp - ebp > 0x100000) break;
        ebp = nextEbp;
    }
    return depth;
}

static void yoreRecordProfileStack(KThread* thread, U64 elapsedUs) {
    if (!yoreProfileActive || !elapsedUs || !thread || !thread->process || !thread->cpu) return;
    U32 pid = thread->process->id;
    U32 eips[YORE_PROFILE_STACK_DEPTH];
    U32 depth = yoreCaptureStack(thread, eips);

    U32 hash = pid * 2654435761u;
    for (U32 i = 0; i < depth; ++i) hash = (hash ^ eips[i]) * 16777619u;
    U32 slot = hash & 8191u;
    for (U32 probe = 0; probe < 8192; ++probe) {
        YoreProfileStack& sample = yoreProfileStacks[(slot + probe) & 8191u];
        bool matches = sample.pid == pid && sample.depth == depth &&
            memcmp(sample.eips, eips, depth * sizeof(U32)) == 0;
        if (!sample.pid || matches) {
            sample.pid = pid;
            sample.depth = depth;
            memcpy(sample.eips, eips, depth * sizeof(U32));
            sample.elapsedUs += elapsedUs;
            return;
        }
    }
}

static void yoreWriteIpcStacks() {
    FILE* file = fopen("/d_drive/wine-ipc-stacks.folded", "w");
    if (!file) {
        klog("[YORE PROFILE] failed to open /d_drive/wine-ipc-stacks.folded");
        return;
    }
    fprintf(file, "# units request-count\n");
    for (const auto& request : yoreWineRequests) {
        if (!request.clientDepth) continue;
        KProcessPtr process = KSystem::getProcess(request.pid);
        fprintf(file, "op=%u;%s#%u", request.op,
            process ? process->name.c_str() : "exited", request.pid);
        for (S32 i = (S32)request.clientDepth - 1; i >= 0; --i) {
            BString module = process ? process->getModuleName(request.clientEips[i]) : B("");
            U32 moduleEip = process ? process->getModuleEip(request.clientEips[i]) : request.clientEips[i];
            fprintf(file, ";%s+0x%08x", module.length() ? module.c_str() : "unknown", moduleEip);
        }
        fprintf(file, " 1\n");
    }
    fclose(file);
}

static void yoreWriteFoldedProfile(U32 stoppedMs) {
    FILE* file = fopen("/d_drive/guest-profile.folded", "w");
    if (!file) {
        klog("[YORE PROFILE] failed to open /d_drive/guest-profile.folded");
        return;
    }
    fprintf(file, "# interval_ms %u\n", stoppedMs - yoreProfileStartedMs);
    fprintf(file, "# units microseconds\n");
    fprintf(file, "[emulator];outside_runSlice %llu\n", yoreProfileGapUs);
    fprintf(file, "[emulator];xserver_draw %llu\n", yoreProfileXServerUs);
    fprintf(file, "[emulator];runSlice_other %llu\n", yoreProfileRunSliceOtherUs);
    for (auto& sample : yoreProfileStacks) {
        if (!sample.pid || !sample.elapsedUs || !sample.depth) continue;
        KProcessPtr process = KSystem::getProcess(sample.pid);
        fprintf(file, "%s#%u", process ? process->name.c_str() : "exited", sample.pid);
        for (S32 i = (S32)sample.depth - 1; i >= 0; --i) {
            BString module = process ? process->getModuleName(sample.eips[i]) : B("");
            U32 moduleEip = process ? process->getModuleEip(sample.eips[i]) : sample.eips[i];
            fprintf(file, ";%s+0x%08x", module.length() ? module.c_str() : "unknown", moduleEip);
        }
        fprintf(file, " %llu\n", sample.elapsedUs);
    }
    U32 counts[311] = {};
    for (const auto& request : yoreWineRequests) {
        if (request.op < 311) counts[request.op]++;
    }
    for (U32 op = 0; op < 311; ++op) {
        if (counts[op]) fprintf(file, "# request op=%u count=%u\n", op, counts[op]);
    }
    fclose(file);
}

static void yoreWriteIpcTrace(U64 stoppedUs, YoreWineOpSummary summaries[311]) {
    FILE* trace = fopen("/d_drive/wine-ipc-trace.json", "w");
    if (!trace) {
        klog("[YORE PROFILE] failed to open /d_drive/wine-ipc-trace.json");
        return;
    }
    bool first = true;
    fprintf(trace, "{\"displayTimeUnit\":\"ms\",\"traceEvents\":[\n");
    auto emitPrefix = [&]() {
        if (!first) fprintf(trace, ",\n");
        first = false;
    };
    emitPrefix();
    fprintf(trace, "{\"name\":\"profile_interval\",\"cat\":\"yore.profile\",\"ph\":\"X\",\"ts\":0,\"dur\":%llu,\"pid\":0,\"tid\":0}",
        stoppedUs > yoreProfileStartedUs ? stoppedUs - yoreProfileStartedUs : 0);

    for (const auto& event : yoreTimeline) {
        if (!event.durationUs || event.startUs < yoreProfileStartedUs) continue;
        const char* name = event.kind == YORE_TIMELINE_GUEST_CPU ? "guest_cpu" :
            event.kind == YORE_TIMELINE_CALLBACK_GAP ? "browser_callback_gap" : "xserver_draw";
        const char* category = event.kind == YORE_TIMELINE_GUEST_CPU ? "boxedwine.cpu" : "boxedwine.host";
        emitPrefix();
        fprintf(trace, "{\"name\":\"%s\",\"cat\":\"%s\",\"ph\":\"X\",\"ts\":%llu,\"dur\":%llu,\"pid\":%u,\"tid\":%u,\"args\":{\"eip\":\"0x%08x\"}}",
            name, category, event.startUs - yoreProfileStartedUs, event.durationUs,
            event.pid, event.tid, event.eip);
    }

    for (const auto& syscall : yoreSyscalls) {
        if (syscall.startUs < yoreProfileStartedUs) continue;
        emitPrefix();
        fprintf(trace, "{\"name\":\"syscall %u\",\"cat\":\"boxedwine.syscall\",\"ph\":\"X\",\"ts\":%llu,\"dur\":%llu,\"pid\":%u,\"tid\":%u,\"args\":{\"nr\":%u,\"result\":%d,\"arg1\":%u,\"arg2\":%u,\"arg3\":%u,\"arg4\":%u",
            syscall.number, syscall.startUs - yoreProfileStartedUs, syscall.durationUs,
            syscall.pid, syscall.tid, syscall.number, (S32)syscall.result,
            syscall.args[0], syscall.args[1], syscall.args[2], syscall.args[3]);
        if (syscall.fdPath.length()) {
            fputs(",\"fd_path\":", trace);
            yoreWriteJsonString(trace, syscall.fdPath.c_str());
        }
        fputs("}}", trace);
    }

    for (const auto& request : yoreWineRequests) {
        if (request.op >= 311 || !request.clientSentUs) continue;
        YoreWineOpSummary& summary = summaries[request.op];
        summary.count++;
        if (request.serverReadyUs >= request.clientSentUs)
            summary.queueUs += request.serverReadyUs - request.clientSentUs;
        if (request.serverReplyUs >= request.serverReadyUs && request.serverReadyUs)
            summary.handlerUs += request.serverReplyUs - request.serverReadyUs;
        if (request.clientDoneUs >= request.serverReplyUs && request.serverReplyUs)
            summary.replyUs += request.clientDoneUs - request.serverReplyUs;
        if (request.clientDoneUs >= request.clientSentUs) {
            U64 total = request.clientDoneUs - request.clientSentUs;
            summary.complete++;
            summary.totalUs += total;
            if (total > summary.maxUs) summary.maxUs = total;
            emitPrefix();
            fprintf(trace, "{\"name\":\"wine_server_call op=%u\",\"cat\":\"wine.ipc\",\"ph\":\"X\",\"ts\":%llu,\"dur\":%llu,\"pid\":%u,\"tid\":%u,\"args\":{\"id\":%u,\"op\":%u,\"request_data\":%u,\"reply_data\":%u}}",
                request.op, request.clientSentUs - yoreProfileStartedUs, total,
                request.pid, request.tid, request.id, request.op,
                request.requestDataSize, request.replyDataSize);
        }
        if (request.serverReadyUs >= request.clientSentUs) {
            emitPrefix();
            fprintf(trace, "{\"name\":\"request_queue op=%u\",\"cat\":\"wine.ipc.queue\",\"ph\":\"X\",\"ts\":%llu,\"dur\":%llu,\"pid\":%u,\"tid\":%u,\"args\":{\"id\":%u}}",
                request.op, request.clientSentUs - yoreProfileStartedUs,
                request.serverReadyUs - request.clientSentUs,
                request.pid, request.tid, request.id);
        }
        if (request.serverReplyUs >= request.serverReadyUs && request.serverReadyUs) {
            emitPrefix();
            fprintf(trace, "{\"name\":\"handler op=%u\",\"cat\":\"wine.server\",\"ph\":\"X\",\"ts\":%llu,\"dur\":%llu,\"pid\":%u,\"tid\":%u,\"args\":{\"id\":%u,\"client_pid\":%u,\"client_tid\":%u}}",
                request.op, request.serverReadyUs - yoreProfileStartedUs,
                request.serverReplyUs - request.serverReadyUs,
                request.serverPid, request.serverTid, request.id, request.pid, request.tid);
        }
        if (request.clientDoneUs >= request.serverReplyUs && request.serverReplyUs) {
            emitPrefix();
            fprintf(trace, "{\"name\":\"reply_delivery op=%u\",\"cat\":\"wine.ipc.reply\",\"ph\":\"X\",\"ts\":%llu,\"dur\":%llu,\"pid\":%u,\"tid\":%u,\"args\":{\"id\":%u}}",
                request.op, request.serverReplyUs - yoreProfileStartedUs,
                request.clientDoneUs - request.serverReplyUs,
                request.pid, request.tid, request.id);
        }
    }
    fprintf(trace, "\n]}\n");
    fclose(trace);
}

static void yoreWriteIpcSummary(const YoreWineOpSummary summaries[311]) {
    FILE* summary = fopen("/d_drive/wine-ipc-summary.csv", "w");
    if (!summary) {
        klog("[YORE PROFILE] failed to open /d_drive/wine-ipc-summary.csv");
        return;
    }
    fprintf(summary, "op,count,complete,incomplete,total_us,queue_us,handler_us,reply_us,max_us\n");
    for (U32 op = 0; op < 311; ++op) {
        const YoreWineOpSummary& item = summaries[op];
        if (!item.count) continue;
        fprintf(summary, "%u,%u,%u,%u,%llu,%llu,%llu,%llu,%llu\n", op,
            item.count, item.complete, item.count - item.complete,
            item.totalUs, item.queueUs, item.handlerUs, item.replyUs, item.maxUs);
    }
    fclose(summary);
}

extern "C" void yore_profile_start() {
    memset(yoreProfileStacks, 0, sizeof(yoreProfileStacks));
    yoreWineRequests.clear();
    yoreTimeline.clear();
    yoreSyscalls.clear();
    yoreWineRequests.reserve(65536);
    yoreTimeline.reserve(262144);
    yoreSyscalls.reserve(524288);
    yoreWineNextRequestId = 1;
    yoreWineServerActiveIndex = 0;
    yoreProfileGapUs = 0;
    yoreProfileXServerUs = 0;
    yoreProfileRunSliceOtherUs = 0;
    yoreProfileStartedUs = KSystem::getMicroCounter();
    yoreProfileLastSliceEndUs = yoreProfileStartedUs;
    yoreProfileStartedMs = KSystem::getMilliesSinceStart();
    yoreProfileActive = true;
}

extern "C" void yore_profile_stop() {
    U32 stoppedMs = KSystem::getMilliesSinceStart();
    U64 stoppedUs = KSystem::getMicroCounter();
    if (yoreProfileLastSliceEndUs && stoppedUs > yoreProfileLastSliceEndUs) {
        yoreProfileGapUs += stoppedUs - yoreProfileLastSliceEndUs;
        yoreRecordTimeline(YORE_TIMELINE_CALLBACK_GAP, yoreProfileLastSliceEndUs,
            stoppedUs - yoreProfileLastSliceEndUs);
    }
    yoreProfileActive = false;
    YoreWineOpSummary summaries[311] = {};
    yoreWriteFoldedProfile(stoppedMs);
    yoreWriteIpcStacks();
    yoreWriteIpcTrace(stoppedUs, summaries);
    yoreWriteIpcSummary(summaries);
}

U64 yoreProfileRunSliceStart() {
    if (!yoreProfileActive) return 0;
    U64 now = KSystem::getMicroCounter();
    if (yoreProfileLastSliceEndUs && now > yoreProfileLastSliceEndUs) {
        yoreProfileGapUs += now - yoreProfileLastSliceEndUs;
        yoreRecordTimeline(YORE_TIMELINE_CALLBACK_GAP, yoreProfileLastSliceEndUs,
            now - yoreProfileLastSliceEndUs);
    }
    return now;
}

void yoreProfileRunSliceEnd(U64 startUs, U64 guestUs, U64 drawUs) {
    if (!yoreProfileActive || !startUs) return;
    U64 endUs = KSystem::getMicroCounter();
    U64 totalUs = endUs - startUs;
    yoreProfileXServerUs += drawUs;
    if (totalUs > guestUs + drawUs) yoreProfileRunSliceOtherUs += totalUs - guestUs - drawUs;
    yoreProfileLastSliceEndUs = endUs;
}

void yoreProfileRecordThreadSlice(KThread* thread, U64 startUs, U64 durationUs) {
    if (!yoreProfileActive) return;
    yoreRecordProfileStack(thread, durationUs);
    yoreRecordTimeline(YORE_TIMELINE_GUEST_CPU, startUs, durationUs, thread);
}

void yoreProfileRecordXserverDraw(U64 startUs, U64 durationUs) {
    yoreRecordTimeline(YORE_TIMELINE_XSERVER_DRAW, startUs, durationUs);
}

void yoreProfileRecordSyscall(KThread* thread, U32 number, U64 startUs, U64 durationUs,
    U32 result, U32 arg1, U32 arg2, U32 arg3, U32 arg4) {
    if (!yoreProfileActive || !thread || !thread->process) return;
    YoreSyscallTrace syscall = {};
    syscall.startUs = startUs;
    syscall.durationUs = durationUs;
    syscall.pid = thread->process->id;
    syscall.tid = thread->id;
    syscall.number = number;
    syscall.result = result;
    syscall.args[0] = arg1;
    syscall.args[1] = arg2;
    syscall.args[2] = arg3;
    syscall.args[3] = arg4;
    if (number == 4 || number == 146 || number == 181) {
        KFileDescriptorPtr descriptor = thread->process->getFileDescriptor((FD)arg1);
        if (descriptor && descriptor->kobject)
            syscall.fdPath = descriptor->kobject->selfFd();
    }
    yoreSyscalls.push_back(syscall);
}

void yoreProfileWineClientRequest(KThread* thread, U64 requestChannel, U32 op, U32 requestDataSize) {
    if (!yoreProfileActive || !thread || !thread->process || op >= 311) return;
    YoreWineRequestTrace request = {};
    request.id = yoreWineNextRequestId++;
    request.pid = thread->process->id;
    request.tid = thread->id;
    request.op = op;
    request.requestDataSize = requestDataSize;
    request.clientDepth = yoreCaptureStack(thread, request.clientEips);
    request.requestChannel = requestChannel;
    request.clientSentUs = KSystem::getMicroCounter();
    yoreWineRequests.push_back(request);
}

void yoreProfileWineServerRead(KThread* thread, U64 requestChannel, U32 buffer, U32 count) {
    if (!yoreProfileActive || !thread || !thread->process || !count) return;
    U64 now = KSystem::getMicroCounter();
    if (yoreWineServerActiveIndex) {
        YoreWineRequestTrace& active = yoreWineRequests[yoreWineServerActiveIndex - 1];
        if (!active.serverReadyUs && active.requestChannel == requestChannel) {
            active.serverRequestBytes += count;
            if (active.serverRequestBytes >= 64 + active.requestDataSize) active.serverReadyUs = now;
            return;
        }
    }
    if (count != 64 || !thread->memory->canRead(buffer, 12)) return;
    U32 op = thread->memory->readd(buffer);
    U32 requestDataSize = thread->memory->readd(buffer + 4);
    if (op >= 311) return;
    for (size_t i = yoreWineRequests.size(); i-- > 0;) {
        YoreWineRequestTrace& request = yoreWineRequests[i];
        if (!request.serverFirstReadUs && request.requestChannel == requestChannel && request.op == op) {
            request.serverPid = thread->process->id;
            request.serverTid = thread->id;
            request.requestDataSize = requestDataSize;
            request.serverRequestBytes = count;
            request.serverFirstReadUs = now;
            if (count >= 64 + requestDataSize) request.serverReadyUs = now;
            yoreWineServerActiveIndex = (U32)i + 1;
            return;
        }
    }
}

void yoreProfileWineServerReply(KThread* thread, U32 replyDataSize) {
    if (!yoreProfileActive || !thread || !yoreWineServerActiveIndex) return;
    YoreWineRequestTrace& request = yoreWineRequests[yoreWineServerActiveIndex - 1];
    request.serverPid = thread->process->id;
    request.serverTid = thread->id;
    request.replyDataSize = replyDataSize;
    request.serverReplyUs = KSystem::getMicroCounter();
    yoreWineServerActiveIndex = 0;
}

void yoreProfileWineClientReply(KThread* thread, U32 buffer, U32 count) {
    if (!yoreProfileActive || !thread || !thread->process || !count) return;
    for (size_t i = yoreWineRequests.size(); i-- > 0;) {
        YoreWineRequestTrace& request = yoreWineRequests[i];
        if (request.pid != thread->process->id || request.tid != thread->id || request.clientDoneUs) continue;
        U32 copyOffset = request.clientReplyBytes;
        if (copyOffset < sizeof(request.replyHeader)) {
            U32 copyCount = std::min(count, (U32)sizeof(request.replyHeader) - copyOffset);
            if (thread->memory->canRead(buffer, copyCount)) {
                thread->memory->memcpy(request.replyHeader + copyOffset, buffer, copyCount);
                request.replyHeaderBytes += copyCount;
            }
        }
        request.clientReplyBytes += count;
        if (request.replyHeaderBytes >= sizeof(request.replyHeader)) {
            memcpy(&request.replyDataSize, request.replyHeader + 4, sizeof(request.replyDataSize));
            if (request.clientReplyBytes >= 64 + request.replyDataSize)
                request.clientDoneUs = KSystem::getMicroCounter();
        }
        return;
    }
}

#endif
