#include "phase2-codec.h"
#include "phase2-state.h"

#include <bit>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <unistd.h>

#include <array>
#include <limits>
#include <span>
#include <string>
#include <variant>
#include <vector>

namespace phase2 = yore::native::phase2;

namespace {

size_t assertions = 0;

[[noreturn]] void Fail(const char *expression, int line) {
  std::fprintf(stderr, "phase2 assertion failed at line %d: %s\n", line,
               expression);
  std::exit(1);
}

#define EXPECT(value)                                                          \
  do {                                                                         \
    assertions++;                                                              \
    if (!(value))                                                              \
      Fail(#value, __LINE__);                                                  \
  } while (false)

phase2::SurfaceOffer MakeOffer(uint64_t generation = 1) {
  phase2::SlotLayout layout;
  EXPECT(phase2::ComputeSlotLayout(768, 1088,
                                   static_cast<uint32_t>(getpagesize()),
                                   &layout) == phase2::CodecError::None);
  return {generation,
          generation,
          std::bit_cast<uint64_t>(384.0),
          std::bit_cast<uint64_t>(544.0),
          std::bit_cast<uint64_t>(2.0),
          layout,
          phase2::kSlotCount};
}

phase2::FrameCommit ConfirmCommitEnqueued(phase2::BoundedCommitQueue *queue) {
  const phase2::FrameCommit *front = queue->Front();
  EXPECT(front != nullptr);
  phase2::FrameCommit value = *front;
  EXPECT(queue->ConfirmFrontEnqueued());
  return value;
}

phase2::HelperOutbound
ConfirmHelperOutbound(phase2::HelperSurfaceState *helper) {
  const phase2::HelperOutbound *front = helper->NextOutbound();
  EXPECT(front != nullptr);
  phase2::HelperOutbound value = *front;
  EXPECT(helper->ConfirmOutboundEnqueued() == phase2::StateError::None);
  return value;
}

void TestCodecsAndLayout() {
  phase2::SlotLayout layout;
  EXPECT(phase2::ComputeSlotLayout(768, 1088,
                                   static_cast<uint32_t>(getpagesize()),
                                   &layout) == phase2::CodecError::None);
  EXPECT(layout.rowBytes == 3072);
  EXPECT(layout.pixelBytes == 3072ull * 1088);
  EXPECT(layout.pixelOffset >= phase2::kSlotHeaderBytes);
  EXPECT(layout.pixelOffset % getpagesize() == 0);
  EXPECT(layout.mappingBytes % getpagesize() == 0);
  EXPECT(layout.mappingBytes >= layout.pixelOffset + layout.pixelBytes);
  EXPECT(layout.mappingBytes <= phase2::kMaximumSlotMappingBytes);
  EXPECT(phase2::kMaximumMappedBytes == 96ull * 1024 * 1024);
  EXPECT(phase2::ComputeSlotLayout(
             2048, 2048, static_cast<uint32_t>(getpagesize()), &layout) ==
         phase2::CodecError::CapacityExceeded);
  EXPECT(phase2::ComputeSlotLayout(0, 1, static_cast<uint32_t>(getpagesize()),
                                   &layout) ==
         phase2::CodecError::InvalidValue);
  EXPECT(phase2::ComputeSlotLayout(1, 1, 1000, &layout) ==
         phase2::CodecError::InvalidValue);

  phase2::SurfaceOffer offer = MakeOffer(7);
  phase2::CodecError error = phase2::CodecError::IoError;
  std::vector<uint8_t> encoded = phase2::EncodeSurfaceOffer(offer, &error);
  EXPECT(error == phase2::CodecError::None);
  EXPECT(encoded.size() == 88);
  EXPECT(encoded[0] == 7 && encoded[1] == 0);
  phase2::SurfaceOffer decoded;
  EXPECT(phase2::DecodeSurfaceOffer(encoded, &decoded) ==
         phase2::CodecError::None);
  EXPECT(decoded.surfaceGeneration == offer.surfaceGeneration);
  EXPECT(decoded.layout.mappingBytes == offer.layout.mappingBytes);
  EXPECT(decoded.descriptorCount == phase2::kSlotCount);
  offer.scaleBits = std::bit_cast<uint64_t>(1.0);
  encoded = phase2::EncodeSurfaceOffer(offer, &error);
  EXPECT(error == phase2::CodecError::None);
  EXPECT(phase2::DecodeSurfaceOffer(encoded, &decoded) ==
         phase2::CodecError::None);
  EXPECT(std::bit_cast<double>(decoded.scaleBits) == 1.0);
  offer.scaleBits = std::bit_cast<uint64_t>(2.0);
  encoded = phase2::EncodeSurfaceOffer(offer, &error);
  EXPECT(phase2::DecodeSurfaceOffer(std::span<const uint8_t>(encoded).first(10),
                                    &decoded) == phase2::CodecError::WrongSize);
  encoded[87] = 1;
  EXPECT(phase2::DecodeSurfaceOffer(encoded, &decoded) ==
         phase2::CodecError::InvalidValue);
  encoded[87] = 0;
  yore::native::transport::StoreU64(encoded, 32,
                                    std::bit_cast<uint64_t>(__builtin_nan("")));
  EXPECT(phase2::DecodeSurfaceOffer(encoded, &decoded) ==
         phase2::CodecError::InvalidValue);

  phase2::FrameCommit commit{7, 11, 2};
  encoded = phase2::EncodeFrameCommit(commit, &error);
  EXPECT(error == phase2::CodecError::None && encoded.size() == 24);
  phase2::FrameCommit decodedCommit;
  EXPECT(phase2::DecodeFrameCommit(encoded, &decodedCommit) ==
         phase2::CodecError::None);
  EXPECT(decodedCommit.surfaceGeneration == 7 &&
         decodedCommit.frameSequence == 11 && decodedCommit.slot == 2);
  encoded[23] = 1;
  EXPECT(phase2::DecodeFrameCommit(encoded, &decodedCommit) ==
         phase2::CodecError::InvalidValue);

  phase2::FrameRelease release{7, 11, 2, phase2::ReleaseDisposition::Displayed};
  encoded = phase2::EncodeFrameRelease(release, &error);
  phase2::FrameRelease decodedRelease;
  EXPECT(phase2::DecodeFrameRelease(encoded, &decodedRelease) ==
         phase2::CodecError::None);
  EXPECT(decodedRelease.disposition == phase2::ReleaseDisposition::Displayed);

  phase2::RetireValue retire{7, 11, phase2::RetireReason::Replaced};
  encoded = phase2::EncodeRetireValue(retire, &error);
  phase2::RetireValue decodedRetire;
  EXPECT(phase2::DecodeRetireValue(encoded, &decodedRetire) ==
         phase2::CodecError::None);
  EXPECT(decodedRetire.lastAcceptedFrameSequence == 11);

  phase2::FixtureControlValue fixture{
      7, phase2::FixtureControlAction::BeginLiveIdle};
  encoded = phase2::EncodeFixtureControl(fixture, &error);
  EXPECT(error == phase2::CodecError::None && encoded.size() == 16);
  phase2::FixtureControlValue decodedFixture;
  EXPECT(phase2::DecodeFixtureControl(encoded, &decodedFixture) ==
         phase2::CodecError::None);
  EXPECT(decodedFixture.surfaceGeneration == 7);
  EXPECT(decodedFixture.action == phase2::FixtureControlAction::BeginLiveIdle);
  yore::native::transport::StoreU32(encoded, 8, 2);
  EXPECT(phase2::DecodeFixtureControl(encoded, &decodedFixture) ==
         phase2::CodecError::None);
  EXPECT(decodedFixture.action == phase2::FixtureControlAction::Invalidate);
  yore::native::transport::StoreU32(encoded, 12, 1);
  EXPECT(phase2::DecodeFixtureControl(encoded, &decodedFixture) ==
         phase2::CodecError::InvalidValue);
}

void TestPublicationHeader() {
  phase2::SurfaceOffer offer = MakeOffer(21);
  void *mapping = mmap(nullptr, offer.layout.mappingBytes,
                       PROT_READ | PROT_WRITE, MAP_ANON | MAP_SHARED, -1, 0);
  EXPECT(mapping != MAP_FAILED);
  std::span<uint8_t> header(static_cast<uint8_t *>(mapping),
                            phase2::kSlotHeaderBytes);
  EXPECT(phase2::InitializeSlotHeader(header, offer.layout,
                                      offer.surfaceGeneration) ==
         phase2::CodecError::None);
  EXPECT(phase2::AcquirePublishedSlot(header, offer.layout,
                                      offer.surfaceGeneration,
                                      0) == phase2::CodecError::None);
  EXPECT(phase2::PublishSlot(header, offer.layout, offer.surfaceGeneration,
                             9) == phase2::CodecError::None);
  EXPECT(phase2::AcquirePublishedSlot(header, offer.layout,
                                      offer.surfaceGeneration,
                                      9) == phase2::CodecError::None);
  EXPECT(phase2::PublishSlot(header, offer.layout, offer.surfaceGeneration,
                             10) == phase2::CodecError::InvalidValue);
  EXPECT(phase2::ResetReleasedSlot(header, 8) ==
         phase2::CodecError::InvalidValue);
  EXPECT(phase2::ResetReleasedSlot(header, 9) == phase2::CodecError::None);
  EXPECT(phase2::AcquirePublishedSlot(header, offer.layout,
                                      offer.surfaceGeneration,
                                      0) == phase2::CodecError::None);
  EXPECT(munmap(mapping, offer.layout.mappingBytes) == 0);
}

void TestProducerTransaction() {
  phase2::ProducerGeneration producer(31);
  phase2::BoundedCommitQueue full(0);
  auto lease = producer.BeginCopy();
  EXPECT(lease.has_value());
  bool accepted = true;
  EXPECT(producer.Publish(*lease, 1, &full, &accepted) ==
         phase2::StateError::QueueFull);
  EXPECT(!accepted);
  EXPECT(producer.busySlots() == 0);

  phase2::BoundedCommitQueue queue(3);
  std::array<phase2::CopyLease, phase2::kSlotCount> leases;
  for (size_t index = 0; index < phase2::kSlotCount; index++) {
    auto next = producer.BeginCopy();
    EXPECT(next.has_value());
    leases[index] = *next;
    EXPECT(producer.Publish(*next, index + 1, &queue, &accepted) ==
           phase2::StateError::None);
    EXPECT(accepted);
  }
  EXPECT(!producer.BeginCopy().has_value());
  EXPECT(producer.busySlots() == phase2::kSlotCount);
  EXPECT(producer.RequestRetire(phase2::RetireReason::Replaced) ==
         phase2::StateError::None);
  EXPECT(!producer.BeginCopy().has_value());
  phase2::BoundedProducerLifecycleQueue lifecycle(1);
  EXPECT(producer.QueueRetireReady(queue, &lifecycle) ==
         phase2::StateError::QueueFull);
  for (uint64_t sequence = 1; sequence <= phase2::kSlotCount; sequence++) {
    phase2::FrameCommit commit = ConfirmCommitEnqueued(&queue);
    EXPECT(commit.frameSequence == sequence);
  }
  EXPECT(lifecycle.TryEnqueue(phase2::SurfaceReleasedValue{999}));
  EXPECT(producer.QueueRetireReady(queue, &lifecycle) ==
         phase2::StateError::QueueFull);
  EXPECT(lifecycle.ConfirmFrontEnqueued());
  EXPECT(producer.QueueRetireReady(queue, &lifecycle) ==
         phase2::StateError::None);
  EXPECT(producer.QueueRetireReady(queue, &lifecycle) ==
         phase2::StateError::InvalidTransition);
  const phase2::ProducerLifecycle *lifecycleFront = lifecycle.Front();
  EXPECT(lifecycleFront != nullptr);
  EXPECT(lifecycle.size() == 1);
  EXPECT(std::holds_alternative<phase2::RetireValue>(*lifecycleFront));
  phase2::RetireValue ready = std::get<phase2::RetireValue>(*lifecycleFront);
  EXPECT(ready.lastAcceptedFrameSequence == phase2::kSlotCount);
  EXPECT(producer.ReceiveSurfaceRetire(ready) ==
         phase2::StateError::InvalidTransition);
  EXPECT(producer.ConfirmLifecycleEnqueued(&lifecycle) ==
         phase2::StateError::None);
  EXPECT(lifecycle.Front() == nullptr);
  EXPECT(producer.ConfirmLifecycleEnqueued(&lifecycle) ==
         phase2::StateError::InvalidTransition);
  EXPECT(producer.ReceiveSurfaceRetire(ready) ==
         phase2::StateError::ReleasesRemain);
  for (uint64_t sequence = 1; sequence <= phase2::kSlotCount; sequence++) {
    phase2::FrameRelease release{31, sequence, leases[sequence - 1].slot,
                                 phase2::ReleaseDisposition::Displayed};
    EXPECT(producer.ReceiveRelease(release) == phase2::StateError::None);
    EXPECT(producer.ReceiveRelease(release) ==
           phase2::StateError::DuplicateFrame);
  }
  EXPECT(producer.ReceiveSurfaceRetire(ready) == phase2::StateError::None);
  EXPECT(lifecycle.TryEnqueue(
      phase2::RetireValue{999, 0, phase2::RetireReason::Shutdown}));
  EXPECT(producer.QueueSurfaceReleasedAfterUnmap(&lifecycle) ==
         phase2::StateError::QueueFull);
  EXPECT(lifecycle.ConfirmFrontEnqueued());
  EXPECT(producer.QueueSurfaceReleasedAfterUnmap(&lifecycle) ==
         phase2::StateError::None);
  EXPECT(producer.QueueSurfaceReleasedAfterUnmap(&lifecycle) ==
         phase2::StateError::InvalidTransition);
  lifecycleFront = lifecycle.Front();
  EXPECT(lifecycleFront != nullptr);
  EXPECT(std::holds_alternative<phase2::SurfaceReleasedValue>(*lifecycleFront));
  EXPECT(std::get<phase2::SurfaceReleasedValue>(*lifecycleFront).generation ==
         31);
  EXPECT(!producer.released());
  EXPECT(producer.ConfirmLifecycleEnqueued(&lifecycle) ==
         phase2::StateError::None);
  EXPECT(lifecycle.Front() == nullptr);
  EXPECT(producer.released());
}

phase2::FrameRelease ExpectRelease(const phase2::HelperOutbound &value,
                                   uint64_t generation, uint64_t sequence,
                                   phase2::ReleaseDisposition disposition) {
  EXPECT(std::holds_alternative<phase2::FrameRelease>(value));
  phase2::FrameRelease release = std::get<phase2::FrameRelease>(value);
  EXPECT(release.surfaceGeneration == generation);
  EXPECT(release.frameSequence == sequence);
  EXPECT(release.disposition == disposition);
  return release;
}

void TestConsumerAndRetirementLifetime() {
  phase2::HelperSurfaceState helper;
  EXPECT(helper.Offer(1) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(1) == phase2::StateError::None);
  phase2::FrameCommit first{1, 1, 0};
  EXPECT(helper.ReceiveCommit(first) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(first) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(first) == phase2::StateError::None);

  phase2::FrameCommit second{1, 2, 1};
  EXPECT(helper.ReceiveCommit(second) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(second) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(second) == phase2::StateError::None);
  EXPECT(helper.releasedFrames(1) ==
         0); // drawRect return alone changes nothing.
  EXPECT(helper.DropConsumer(first) == phase2::StateError::None);
  EXPECT(helper.releasedFrames(1) == 1);
  phase2::HelperOutbound outbound = ConfirmHelperOutbound(&helper);
  ExpectRelease(outbound, 1, 1, phase2::ReleaseDisposition::Displayed);

  EXPECT(helper.Offer(2) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(2) == phase2::StateError::None);
  EXPECT(helper.Offer(3) == phase2::StateError::GenerationLimit);
  phase2::FrameCommit replacement{2, 1, 0};
  EXPECT(helper.ReceiveCommit(replacement) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(replacement) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(replacement) == phase2::StateError::None);

  EXPECT(helper.RequestRetire(1, phase2::RetireReason::Replaced) ==
         phase2::StateError::None);
  outbound = ConfirmHelperOutbound(&helper);
  EXPECT(std::holds_alternative<phase2::RetireRequestValue>(outbound));
  phase2::FrameCommit crossedLate{1, 3, 2};
  EXPECT(helper.ReceiveCommit(crossedLate) == phase2::StateError::None);
  EXPECT(helper.acceptedFrames(1) == 3);
  phase2::RetireValue ready{1, 3, phase2::RetireReason::Replaced};
  EXPECT(helper.ReceiveRetireReady(ready) == phase2::StateError::None);
  EXPECT(helper.ReceiveCommit({1, 4, 0}) == phase2::StateError::StaleFrame);
  EXPECT(helper.acceptedFrames(1) == 3);
  EXPECT(helper.QueueSurfaceRetire(1) == phase2::StateError::ConsumersRemain);
  EXPECT(helper.DropConsumer(second) == phase2::StateError::None);
  EXPECT(helper.QueueSurfaceRetire(1) == phase2::StateError::None);

  outbound = ConfirmHelperOutbound(&helper);
  ExpectRelease(outbound, 1, 3, phase2::ReleaseDisposition::Stale);
  outbound = ConfirmHelperOutbound(&helper);
  ExpectRelease(outbound, 1, 2, phase2::ReleaseDisposition::Displayed);
  EXPECT(helper.ReceiveSurfaceReleased(1) ==
         phase2::StateError::InvalidTransition);
  outbound = ConfirmHelperOutbound(&helper);
  EXPECT(std::holds_alternative<phase2::RetireValue>(outbound));
  EXPECT(helper.ReceiveSurfaceReleased(1) == phase2::StateError::None);
  EXPECT(helper.mappedGenerations() == 1);
  EXPECT(helper.Offer(3) == phase2::StateError::None);
}

void TestPendingCancellationAndTeardown() {
  phase2::HelperSurfaceState helper;
  EXPECT(helper.Offer(8) == phase2::StateError::None);
  EXPECT(helper.RejectOffer(8) == phase2::StateError::None);
  EXPECT(helper.mappedGenerations() == 0);
  EXPECT(helper.Offer(8) == phase2::StateError::NonmonotonicGeneration);
  EXPECT(helper.Offer(9) == phase2::StateError::None);
  EXPECT(helper.RejectOffer(9) == phase2::StateError::None);
  EXPECT(helper.Offer(10) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(10) == phase2::StateError::None);
  EXPECT(helper.RequestRetire(10, phase2::RetireReason::PendingCancelled) ==
         phase2::StateError::None);
  ConfirmHelperOutbound(&helper);
  phase2::RetireValue ready{10, 0, phase2::RetireReason::PendingCancelled};
  EXPECT(helper.ReceiveRetireReady(ready) == phase2::StateError::None);
  EXPECT(helper.QueueSurfaceRetire(10) == phase2::StateError::None);
  EXPECT(helper.ReceiveSurfaceReleased(10) ==
         phase2::StateError::InvalidTransition);
  ConfirmHelperOutbound(&helper);
  EXPECT(helper.ReceiveSurfaceReleased(10) == phase2::StateError::None);
  EXPECT(helper.Offer(10) == phase2::StateError::NonmonotonicGeneration);
  EXPECT(helper.Offer(9) == phase2::StateError::NonmonotonicGeneration);
  EXPECT(helper.ReceiveCommit({10, 1, 0}) ==
         phase2::StateError::UnknownGeneration);

  EXPECT(helper.Offer(11) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(11) == phase2::StateError::None);
  phase2::FrameCommit frame{11, 1, 0};
  EXPECT(helper.ReceiveCommit(frame) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(frame) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(frame) == phase2::StateError::None);
  EXPECT(helper.RequestRetire(11, phase2::RetireReason::Shutdown) ==
         phase2::StateError::None);
  ConfirmHelperOutbound(&helper);
  ready = {11, 1, phase2::RetireReason::Shutdown};
  EXPECT(helper.ReceiveRetireReady(ready) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(frame) == phase2::StateError::InvalidTransition);
  EXPECT(helper.InstallCurrent(frame) == phase2::StateError::InvalidTransition);
  EXPECT(helper.QueueSurfaceRetire(11) == phase2::StateError::ConsumersRemain);
  EXPECT(helper.BeginConsumerTeardown(11) == phase2::StateError::None);
  EXPECT(helper.QueueSurfaceRetire(11) == phase2::StateError::ConsumersRemain);
  EXPECT(helper.RetainConsumer(frame) == phase2::StateError::InvalidTransition);
  EXPECT(helper.InstallCurrent(frame) == phase2::StateError::InvalidTransition);
  EXPECT(helper.DropConsumer(frame) == phase2::StateError::None);
  EXPECT(helper.QueueSurfaceRetire(11) == phase2::StateError::None);
  phase2::HelperOutbound release = ConfirmHelperOutbound(&helper);
  ExpectRelease(release, 11, 1, phase2::ReleaseDisposition::Displayed);
  ConfirmHelperOutbound(&helper);
  EXPECT(helper.ReceiveSurfaceReleased(11) == phase2::StateError::None);

  EXPECT(helper.Offer(12) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(12) == phase2::StateError::None);
  frame = {12, 1, 0};
  EXPECT(helper.ReceiveCommit(frame) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(frame) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(frame) == phase2::StateError::None);
  EXPECT(helper.RequestRetire(12, phase2::RetireReason::Shutdown) ==
         phase2::StateError::None);
  ConfirmHelperOutbound(&helper);
  ready = {12, 1, phase2::RetireReason::Shutdown};
  EXPECT(helper.ReceiveRetireReady(ready) == phase2::StateError::None);
  EXPECT(helper.ConfirmConsumersDroppedForTeardown(11) ==
         phase2::StateError::UnknownGeneration);
  EXPECT(helper.ConfirmConsumersDroppedForTeardown(12) ==
         phase2::StateError::None);
  EXPECT(helper.RetainConsumer(frame) == phase2::StateError::InvalidTransition);
  EXPECT(helper.InstallCurrent(frame) == phase2::StateError::InvalidTransition);
  EXPECT(helper.QueueSurfaceRetire(12) == phase2::StateError::None);
  release = ConfirmHelperOutbound(&helper);
  ExpectRelease(release, 12, 1, phase2::ReleaseDisposition::Displayed);
  ConfirmHelperOutbound(&helper);
  EXPECT(helper.ReceiveSurfaceReleased(12) == phase2::StateError::None);
}

void TestGeometrySupersessionOwnership() {
  phase2::LatestRevisionQueue revisions;
  EXPECT(revisions.Observe(1) == phase2::StateError::None);
  for (uint64_t revision = 2; revision <= 128; revision++)
    EXPECT(revisions.Observe(revision) == phase2::StateError::None);
  EXPECT(revisions.pending() == 128);
  EXPECT(revisions.Confirm(127) == phase2::StateError::RevisionMismatch);
  EXPECT(revisions.pending() == 128);
  EXPECT(revisions.Confirm(128) == phase2::StateError::None);
  EXPECT(!revisions.pending().has_value());
  EXPECT(revisions.Observe(128) ==
         phase2::StateError::NonmonotonicRevision);
  EXPECT(revisions.Observe(127) ==
         phase2::StateError::NonmonotonicRevision);

  phase2::MonotonicGenerationSource generations;
  EXPECT(generations.Take() == 1);
  EXPECT(generations.Take() == 2);
  EXPECT(generations.Take() == 3);
  phase2::MonotonicGenerationSource lastGeneration(
      std::numeric_limits<uint64_t>::max());
  EXPECT(lastGeneration.Take() == std::numeric_limits<uint64_t>::max());
  EXPECT(lastGeneration.exhausted());
  EXPECT(!lastGeneration.Take().has_value());

  // A producer copy that crossed a retirement request is still published and
  // released through the ordered handshake; it is never silently abandoned.
  phase2::ProducerGeneration crossedProducer(2);
  auto crossedLease = crossedProducer.BeginCopy();
  EXPECT(crossedLease.has_value());
  EXPECT(crossedProducer.RequestRetire(
             phase2::RetireReason::PendingCancelled) ==
         phase2::StateError::None);
  phase2::BoundedCommitQueue crossedCommits(1);
  bool accepted = false;
  EXPECT(crossedProducer.Publish(*crossedLease, 1, &crossedCommits,
                                 &accepted) == phase2::StateError::None);
  EXPECT(accepted);
  EXPECT(ConfirmCommitEnqueued(&crossedCommits).surfaceGeneration == 2);
  phase2::BoundedProducerLifecycleQueue crossedLifecycle(2);
  EXPECT(crossedProducer.QueueRetireReady(crossedCommits,
                                          &crossedLifecycle) ==
         phase2::StateError::None);
  phase2::RetireValue crossedReady =
      std::get<phase2::RetireValue>(*crossedLifecycle.Front());
  EXPECT(crossedReady.lastAcceptedFrameSequence == 1);
  EXPECT(crossedProducer.ConfirmLifecycleEnqueued(&crossedLifecycle) ==
         phase2::StateError::None);
  EXPECT(crossedProducer.ReceiveSurfaceRetire(crossedReady) ==
         phase2::StateError::ReleasesRemain);
  EXPECT(crossedProducer.ReceiveRelease(
             {2, 1, crossedLease->slot, phase2::ReleaseDisposition::Stale}) ==
         phase2::StateError::None);
  EXPECT(crossedProducer.ReceiveSurfaceRetire(crossedReady) ==
         phase2::StateError::None);

  // A descriptor offer rejected while its helper-side retirement crosses the
  // stream keeps a producer tombstone until the same ordered lifecycle has
  // completed, even though it never accepted a frame or retained a mapping.
  phase2::ProducerGeneration crossedReject(3);
  EXPECT(crossedReject.RequestRetire(
             phase2::RetireReason::PendingCancelled) ==
         phase2::StateError::None);
  phase2::BoundedCommitQueue noRejectedCommits(1);
  phase2::BoundedProducerLifecycleQueue rejectedLifecycle(1);
  EXPECT(crossedReject.QueueRetireReady(noRejectedCommits,
                                         &rejectedLifecycle) ==
         phase2::StateError::None);
  phase2::RetireValue rejectedReady =
      std::get<phase2::RetireValue>(*rejectedLifecycle.Front());
  EXPECT(rejectedReady.lastAcceptedFrameSequence == 0);
  EXPECT(crossedReject.ConfirmLifecycleEnqueued(&rejectedLifecycle) ==
         phase2::StateError::None);
  EXPECT(crossedReject.ReceiveSurfaceRetire(rejectedReady) ==
         phase2::StateError::None);
  EXPECT(crossedReject.QueueSurfaceReleasedAfterUnmap(&rejectedLifecycle) ==
         phase2::StateError::None);
  EXPECT(crossedReject.ConfirmLifecycleEnqueued(&rejectedLifecycle) ==
         phase2::StateError::None);
  EXPECT(crossedReject.released());

  // G1 remains a zero-shared-consumer visual fallback while a published but
  // not-yet-accepted G2 is cancelled. G3 cannot be admitted until G2's normal
  // retire/release handshake has fully removed its mapping.
  phase2::HelperSurfaceState helper;
  EXPECT(helper.Offer(1) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(1) == phase2::StateError::None);
  phase2::FrameCommit fallback{1, 1, 0};
  EXPECT(helper.ReceiveCommit(fallback) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(fallback) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(fallback) == phase2::StateError::None);
  EXPECT(helper.DropConsumer(fallback) == phase2::StateError::None);

  EXPECT(helper.Offer(2) == phase2::StateError::None);
  EXPECT(helper.RequestRetire(2, phase2::RetireReason::PendingCancelled) ==
         phase2::StateError::None);
  EXPECT(helper.AcceptOffer(2) == phase2::StateError::StaleFrame);
  phase2::HelperOutbound outbound = ConfirmHelperOutbound(&helper);
  EXPECT(std::holds_alternative<phase2::RetireRequestValue>(outbound));
  EXPECT(helper.ReceiveCommit({2, 1, 0}) == phase2::StateError::None);
  EXPECT(helper.Offer(3) == phase2::StateError::GenerationLimit);
  EXPECT(helper.ReceiveRetireReady(
             {2, 1, phase2::RetireReason::PendingCancelled}) ==
         phase2::StateError::None);
  EXPECT(helper.QueueSurfaceRetire(2) == phase2::StateError::None);
  outbound = ConfirmHelperOutbound(&helper);
  ExpectRelease(outbound, 2, 1, phase2::ReleaseDisposition::Stale);
  EXPECT(helper.ReceiveSurfaceReleased(2) ==
         phase2::StateError::InvalidTransition);
  outbound = ConfirmHelperOutbound(&helper);
  EXPECT(std::holds_alternative<phase2::RetireValue>(outbound));
  EXPECT(helper.ReceiveSurfaceReleased(2) == phase2::StateError::None);
  EXPECT(helper.mappedGenerations() == 1);
  EXPECT(helper.Offer(3) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(3) == phase2::StateError::None);

  // Queue admission is transactional: a full lifecycle queue does not mark
  // the second generation retiring, and retry after drain succeeds once.
  phase2::HelperSurfaceState backpressured(1);
  EXPECT(backpressured.Offer(10) == phase2::StateError::None);
  EXPECT(backpressured.AcceptOffer(10) == phase2::StateError::None);
  EXPECT(backpressured.Offer(11) == phase2::StateError::None);
  EXPECT(backpressured.AcceptOffer(11) == phase2::StateError::None);
  EXPECT(backpressured.RequestRetire(
             10, phase2::RetireReason::Replaced) ==
         phase2::StateError::None);
  EXPECT(backpressured.RequestRetire(
             11, phase2::RetireReason::PendingCancelled) ==
         phase2::StateError::QueueFull);
  ConfirmHelperOutbound(&backpressured);
  EXPECT(backpressured.RequestRetire(
             11, phase2::RetireReason::PendingCancelled) ==
         phase2::StateError::None);
}

void TestHelperQueueAtomicity() {
  phase2::HelperSurfaceState helper(1);
  EXPECT(helper.Offer(41) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(41) == phase2::StateError::None);
  EXPECT(helper.RequestRetire(41, phase2::RetireReason::PendingCancelled) ==
         phase2::StateError::None);
  phase2::FrameCommit crossed{41, 1, 0};
  EXPECT(helper.ReceiveCommit(crossed) == phase2::StateError::QueueFull);
  EXPECT(helper.acceptedFrames(41) == 0);
  const phase2::HelperOutbound *request = helper.NextOutbound();
  EXPECT(request != nullptr &&
         std::holds_alternative<phase2::RetireRequestValue>(*request));
  EXPECT(helper.ReceiveRetireReady(
             {41, 0, phase2::RetireReason::PendingCancelled}) ==
         phase2::StateError::InvalidTransition);
  EXPECT(helper.NextOutbound() == request);
  ConfirmHelperOutbound(&helper);
  EXPECT(helper.ReceiveCommit(crossed) == phase2::StateError::None);
  EXPECT(helper.acceptedFrames(41) == 1);
  EXPECT(helper.releasedFrames(41) == 1);
}

void TestConsumerDropBackpressure() {
  phase2::HelperSurfaceState helper(1);
  EXPECT(helper.Offer(60) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(60) == phase2::StateError::None);
  phase2::FrameCommit first{60, 1, 0};
  phase2::FrameCommit second{60, 2, 1};
  EXPECT(helper.ReceiveCommit(first) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(first) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(first) == phase2::StateError::None);
  EXPECT(helper.ReceiveCommit(second) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(second) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(second) == phase2::StateError::None);
  EXPECT(helper.RequestRetire(60, phase2::RetireReason::Shutdown) ==
         phase2::StateError::None);

  EXPECT(helper.DropConsumer(first) == phase2::StateError::QueueFull);
  EXPECT(helper.DropConsumer(first) == phase2::StateError::InvalidTransition);
  EXPECT(helper.releasedFrames(60) == 0);
  EXPECT(helper.QueuePendingReleases(60) == phase2::StateError::QueueFull);
  EXPECT(helper.releasedFrames(60) == 0);
  ConfirmHelperOutbound(&helper);
  EXPECT(helper.QueuePendingReleases(60) == phase2::StateError::None);
  EXPECT(helper.releasedFrames(60) == 1);
  EXPECT(helper.QueuePendingReleases(60) == phase2::StateError::None);
  phase2::HelperOutbound release = ConfirmHelperOutbound(&helper);
  ExpectRelease(release, 60, 1, phase2::ReleaseDisposition::Displayed);
  EXPECT(helper.outboundSize() == 0);
  EXPECT(helper.QueuePendingReleases(60) == phase2::StateError::None);
  EXPECT(helper.releasedFrames(60) == 1);
}

void TestZeroConsumerCurrentReplacement() {
  phase2::HelperSurfaceState helper;
  EXPECT(helper.Offer(61) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(61) == phase2::StateError::None);
  phase2::FrameCommit first{61, 1, 0};
  phase2::FrameCommit second{61, 2, 1};
  EXPECT(helper.ReceiveCommit(first) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(first) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(first) == phase2::StateError::None);
  EXPECT(helper.DropConsumer(first) == phase2::StateError::None);
  EXPECT(helper.releasedFrames(61) == 0);
  EXPECT(helper.ReceiveCommit(second) == phase2::StateError::None);
  EXPECT(helper.RetainConsumer(second) == phase2::StateError::None);
  EXPECT(helper.InstallCurrent(second) == phase2::StateError::None);
  EXPECT(helper.releasedFrames(61) == 1);
  EXPECT(helper.DropConsumer(first) == phase2::StateError::InvalidTransition);
  phase2::HelperOutbound release = ConfirmHelperOutbound(&helper);
  ExpectRelease(release, 61, 1, phase2::ReleaseDisposition::Displayed);

  phase2::HelperSurfaceState noQueue(0);
  EXPECT(noQueue.Offer(62) == phase2::StateError::None);
  EXPECT(noQueue.AcceptOffer(62) == phase2::StateError::None);
  first = {62, 1, 0};
  second = {62, 2, 1};
  EXPECT(noQueue.ReceiveCommit(first) == phase2::StateError::None);
  EXPECT(noQueue.RetainConsumer(first) == phase2::StateError::None);
  EXPECT(noQueue.InstallCurrent(first) == phase2::StateError::None);
  EXPECT(noQueue.DropConsumer(first) == phase2::StateError::None);
  EXPECT(noQueue.ReceiveCommit(second) == phase2::StateError::None);
  EXPECT(noQueue.RetainConsumer(second) == phase2::StateError::None);
  EXPECT(noQueue.InstallCurrent(second) == phase2::StateError::QueueFull);
  EXPECT(noQueue.DropConsumer(first) == phase2::StateError::InvalidTransition);
  EXPECT(noQueue.QueuePendingReleases(62) == phase2::StateError::QueueFull);
  EXPECT(noQueue.DropConsumer(second) == phase2::StateError::None);
}

void TestBoundedSlotReuse() {
  phase2::HelperSurfaceState helper;
  EXPECT(helper.Offer(42) == phase2::StateError::None);
  EXPECT(helper.AcceptOffer(42) == phase2::StateError::None);
  for (uint64_t sequence = 1; sequence <= 128; sequence++) {
    phase2::FrameCommit commit{
        42, sequence, static_cast<uint16_t>(sequence % phase2::kSlotCount)};
    EXPECT(helper.ReceiveCommit(commit) == phase2::StateError::None);
    EXPECT(helper.SupersedeReady(commit) == phase2::StateError::None);
    phase2::HelperOutbound release = ConfirmHelperOutbound(&helper);
    ExpectRelease(release, 42, sequence,
                  phase2::ReleaseDisposition::Superseded);
  }
  EXPECT(helper.acceptedFrames(42) == 128);
  EXPECT(helper.releasedFrames(42) == 128);
  EXPECT(helper.outboundSize() == 0);
  EXPECT(helper.ReceiveCommit({42, 1, 1}) == phase2::StateError::StaleFrame);
}

bool WriteAll(int descriptor, std::span<const uint8_t> bytes) {
  size_t offset = 0;
  while (offset < bytes.size()) {
    ssize_t written =
        write(descriptor, bytes.data() + offset, bytes.size() - offset);
    if (written > 0) {
      offset += static_cast<size_t>(written);
      continue;
    }
    if (written < 0 && errno == EINTR)
      continue;
    return false;
  }
  return true;
}

bool ReadAll(int descriptor, std::span<uint8_t> bytes) {
  size_t offset = 0;
  while (offset < bytes.size()) {
    size_t requested = std::min<size_t>(1 + offset % 7, bytes.size() - offset);
    ssize_t received = read(descriptor, bytes.data() + offset, requested);
    if (received > 0) {
      offset += static_cast<size_t>(received);
      continue;
    }
    if (received < 0 && errno == EINTR)
      continue;
    return false;
  }
  return true;
}

phase2::OwnedDescriptor AnonymousMapping(uint64_t size) {
  FILE *file = tmpfile();
  EXPECT(file != nullptr);
  int descriptor = fcntl(fileno(file), F_DUPFD_CLOEXEC, 3);
  EXPECT(fclose(file) == 0);
  EXPECT(descriptor >= 0);
  EXPECT(ftruncate(descriptor, static_cast<off_t>(size)) == 0);
  return phase2::OwnedDescriptor(descriptor);
}

bool SendDescriptors(int socket, uint8_t marker,
                     std::span<const int> descriptors) {
  iovec vector{&marker, 1};
  std::vector<uint8_t> control(CMSG_SPACE(sizeof(int) * descriptors.size()));
  msghdr message{};
  message.msg_iov = &vector;
  message.msg_iovlen = 1;
  message.msg_control = control.data();
  message.msg_controllen = control.size();
  cmsghdr *header = CMSG_FIRSTHDR(&message);
  header->cmsg_level = SOL_SOCKET;
  header->cmsg_type = SCM_RIGHTS;
  header->cmsg_len = CMSG_LEN(sizeof(int) * descriptors.size());
  std::memcpy(CMSG_DATA(header), descriptors.data(),
              sizeof(int) * descriptors.size());
  return sendmsg(socket, &message, 0) == 1;
}

size_t CountOpenDescriptors() {
  size_t count = 0;
  for (int descriptor = 0; descriptor < 1024; descriptor++)
    if (fcntl(descriptor, F_GETFD) >= 0 || errno != EBADF)
      count++;
  return count;
}

void TestRealSocketAncillary() {
  int sockets[2];
  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
  phase2::OwnedDescriptor sender(sockets[0]);
  phase2::OwnedDescriptor receiver(sockets[1]);
  phase2::SurfaceOffer offer = MakeOffer(51);
  phase2::CodecError codecError;
  std::vector<uint8_t> encoded = phase2::EncodeSurfaceOffer(offer, &codecError);
  EXPECT(codecError == phase2::CodecError::None);
  EXPECT(WriteAll(sender.get(), std::span<const uint8_t>(encoded).first(3)));
  EXPECT(
      WriteAll(sender.get(), std::span<const uint8_t>(encoded).subspan(3, 17)));
  EXPECT(WriteAll(sender.get(), std::span<const uint8_t>(encoded).subspan(20)));
  std::array<phase2::OwnedDescriptor, phase2::kSlotCount> sources{
      AnonymousMapping(offer.layout.mappingBytes),
      AnonymousMapping(offer.layout.mappingBytes),
      AnonymousMapping(offer.layout.mappingBytes)};
  std::array<int, phase2::kSlotCount> sourceValues{};
  for (size_t index = 0; index < sources.size(); index++)
    sourceValues[index] = sources[index].get();
  // Queue the descriptor marker before the receiver drains the fragmented
  // offer. Exact payload reads must leave that marker and its rights paired.
  EXPECT(
      SendDescriptors(sender.get(), phase2::kDescriptorMarker, sourceValues));
  std::vector<uint8_t> received(encoded.size());
  EXPECT(ReadAll(receiver.get(), received));
  phase2::SurfaceOffer receivedOffer;
  EXPECT(phase2::DecodeSurfaceOffer(received, &receivedOffer) ==
         phase2::CodecError::None);
  phase2::ReceivedSurfaceDescriptors adopted;
  std::string adoptionDetail;
  phase2::CodecError adoptedError = phase2::ReceiveSurfaceDescriptors(
      receiver.get(), receivedOffer, &adopted, &adoptionDetail);
  if (adoptedError != phase2::CodecError::None)
    std::fprintf(stderr, "descriptor adoption failed: %s (%s)\n",
                 phase2::CodecErrorName(adoptedError), adoptionDetail.c_str());
  EXPECT(adoptedError == phase2::CodecError::None);
  for (const auto &descriptor : adopted.descriptors)
    EXPECT((fcntl(descriptor.get(), F_GETFD) & FD_CLOEXEC) != 0);

  auto malformedCase = [&](uint8_t marker, std::span<const int> values,
                           phase2::CodecError expected) {
    size_t before = CountOpenDescriptors();
    EXPECT(SendDescriptors(sender.get(), marker, values));
    phase2::ReceivedSurfaceDescriptors rejected;
    EXPECT(phase2::ReceiveSurfaceDescriptors(receiver.get(), offer,
                                             &rejected) == expected);
    EXPECT(CountOpenDescriptors() == before);
  };
  malformedCase(phase2::kDescriptorMarker,
                std::span<const int>(sourceValues).first(2),
                phase2::CodecError::WrongDescriptorCount);
  malformedCase(0, sourceValues, phase2::CodecError::MalformedAncillary);
  std::vector<int> oversizedRights(254, sourceValues[0]);
  malformedCase(phase2::kDescriptorMarker, oversizedRights,
                phase2::CodecError::WrongDescriptorCount);

  phase2::OwnedDescriptor wrongSize =
      AnonymousMapping(offer.layout.mappingBytes - getpagesize());
  std::array<int, phase2::kSlotCount> wrongValues{
      sources[0].get(), sources[1].get(), wrongSize.get()};
  malformedCase(phase2::kDescriptorMarker, wrongValues,
                phase2::CodecError::DescriptorSize);

  int pipes[2];
  EXPECT(pipe(pipes) == 0);
  phase2::OwnedDescriptor pipeRead(pipes[0]);
  phase2::OwnedDescriptor pipeWrite(pipes[1]);
  std::array<int, phase2::kSlotCount> typeValues{
      sources[0].get(), sources[1].get(), pipeRead.get()};
  malformedCase(phase2::kDescriptorMarker, typeValues,
                phase2::CodecError::DescriptorType);

  int eofSockets[2];
  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, eofSockets) == 0);
  phase2::OwnedDescriptor eofSender(eofSockets[0]);
  phase2::OwnedDescriptor eofReceiver(eofSockets[1]);
  eofSender = phase2::OwnedDescriptor();
  phase2::ReceivedSurfaceDescriptors eofResult;
  EXPECT(
      phase2::ReceiveSurfaceDescriptors(eofReceiver.get(), offer, &eofResult) ==
      phase2::CodecError::EndOfFile);
}

} // namespace

int main() {
  TestCodecsAndLayout();
  TestPublicationHeader();
  TestProducerTransaction();
  TestConsumerAndRetirementLifetime();
  TestPendingCancellationAndTeardown();
  TestGeometrySupersessionOwnership();
  TestHelperQueueAtomicity();
  TestConsumerDropBackpressure();
  TestZeroConsumerCurrentReplacement();
  TestBoundedSlotReuse();
  TestRealSocketAncillary();
  std::printf(
      "{\"schema\":1,\"assertions\":%zu,\"status\":\"pass\","
      "\"coverage\":[\"codec-golden\",\"layout-cap\",\"publication-atomic\","
      "\"producer-enqueue-transaction\","
      "\"producer-lifecycle-peek-confirm\",\"consumer-retention\","
      "\"irreversible-consumer-drop\",\"release-backpressure-retry\","
      "\"downstream-enqueue-confirmation\",\"retire-ordering\","
      "\"generation-cap\",\"generation-highwater\","
      "\"generation-exhaustion\",\"geometry-storm-coalescing\","
       "\"g1-g2-g3-supersession\",\"crossing-accept-retire\","
       "\"crossing-reject-retire\","
      "\"bounded-slot-reuse\",\"pending-cancel\","
      "\"teardown-without-draw\",\"real-stream-scm-rights\","
      "\"descriptor-cloexec\",\"descriptor-failure-close\","
      "\"oversized-rights-close\"]}\n",
      assertions);
  return 0;
}
